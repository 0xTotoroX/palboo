// [INPUT]: App、Runtime、app_mode/app_update、本机认证令牌、target/web 与 ui/panel/popout 资源。
// [OUTPUT]: 正式/开发后台跟随已关联宿主真实退出并清理自有兼容层；独立 Chat 大纲监督随后台启动/退出； serve、认证任务/宿主字体/当前聊天 Git 历史/逐页预览偏好和共享启停设置 API、HTTP/SSE API、设置页、看板和弹出页资源及禁止缓存的阅读器资源；含原生呈现确认的窗口协议及受鉴权的无正文开发状态与仅开发模式开放的工作台唤起接口。
// [POS]: 浏览器监听 loopback；CLI 私有 Unix 套接字复用同一鉴权与关闭流程的服务入口，认证备份协调器在停止活动后重载App并保留监听地址；公开状态剔除聊天正文并携带设置界面外观快照；认证状态携带 Dev 设置地址供旧入口跳转；更新读取/检查/安装和模型控制、窗口租约共用鉴权；操作锁由对应服务管理。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

use crate::{
    config::{Paths, VERSION, write_private},
    lifecycle::Runtime,
    state::App,
};
use anyhow::{Context, Result};
use axum::{
    Json, Router,
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware::{self, Next},
    response::{
        IntoResponse, Response, Sse,
        sse::{Event, KeepAlive},
    },
    routing::{get, post},
};
use fs2::FileExt;
use futures_util::StreamExt;
use rust_embed::RustEmbed;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{convert::Infallible, sync::Arc, time::Duration};
use tokio_stream::wrappers::WatchStream;

#[derive(RustEmbed)]
#[folder = "target/web/"]
struct Assets;

#[derive(Clone)]
struct Service {
    app: Arc<App>,
    token: String,
    port: u16,
    backup: Arc<crate::backup::Coordinator>,
}

struct ApiError(String);
impl From<anyhow::Error> for ApiError {
    fn from(value: anyhow::Error) -> Self {
        Self(value.to_string())
    }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({"ok":false,"code":"request_failed","message":self.0})),
        )
            .into_response()
    }
}

pub async fn serve(
    paths: Paths,
    port: u16,
    endpoint: Option<String>,
    allow_fixture: bool,
) -> Result<()> {
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(paths.root.join("service.lock"))?;
    lock.try_lock_exclusive()
        .context("Palboo 已在运行，请使用 start 打开已有面板")?;
    crate::backup::recover(&paths)?;
    paths.load()?;
    paths.load_key()?;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .context("面板端口被占用，可以使用 --port 0 自动分配")?;
    let port = listener.local_addr()?.port();
    let runtime = Runtime {
        native_desktop: true,
        pid: std::process::id(),
        port,
        token: uuid::Uuid::new_v4().simple().to_string(),
        version: VERSION.into(),
        executable: std::env::current_exe()?,
    };
    let config_listener = crate::config_cli::ipc::Listener::bind()
        .map_err(|error| {
            tracing::warn!(%error, "配置套接字不可用，后台提供本机 TCP 接口");
        })
        .ok();
    let endpoint_record = crate::config_cli::ipc::Endpoint {
        runtime: runtime.clone(),
        socket: config_listener.as_ref().map(|listener| listener.path()),
    };
    write_private(
        &paths.runtime(),
        &serde_json::to_vec_pretty(&endpoint_record)?,
    )?;
    crate::startup::phase("backend");
    if !allow_fixture {
        let provider_paths = paths.clone();
        tokio::spawn(async move {
            crate::features::bot_setup::restore(&provider_paths).await;
        });
        tokio::spawn(async {
            if let Err(error) = crate::agent_plugin::manage(false).await {
                tracing::warn!(%error, "Palboo 插件更新未完成");
            }
        });
    }
    let listener = listener.into_std()?;
    let backup = Arc::new(crate::backup::Coordinator::default());
    let mut disconnected = std::env::var_os("PALBOO_START_DISCONNECTED").is_some();
    let mut restored = false;
    let mut reload_revision = 0;
    let host_lifetime = Arc::new(crate::host_lifetime::Tracker::default());
    loop {
        let listener = tokio::net::TcpListener::from_std(listener.try_clone()?)?;
        let config = paths.load()?;
        let app = App::new(paths.clone(), config, endpoint.clone(), allow_fixture);
        if restored {
            let revision = reload_revision;
            app.settings_revision
                .store(revision, std::sync::atomic::Ordering::SeqCst);
            app.views
                .send_modify(|view| view.configuration_revision = revision);
            app.model_control.lock().await.revision = revision;
            app.surfaces.lock().await.revision = revision;
        }
        let reader =
            crate::reader::start(app.clone(), app.closing.subscribe(), app.views.subscribe())
                .await?;
        let state = Service {
            app: app.clone(),
            token: runtime.token.clone(),
            port,
            backup: backup.clone(),
        };
        let router = router(state);
        if disconnected {
            app.disconnect().await;
        }
        let watcher = app.clone().supervise();
        let notice_cache = (!allow_fixture).then(|| crate::notice_cache::watch(app.clone()));
        let host_watcher = (!allow_fixture).then(|| host_lifetime.watch(app.clone()));
        let chat_outline_watcher = tokio::spawn(crate::chat_outline::watch(app.clone()));
        let icloud = backup.watch_icloud(paths.clone(), app.closing.subscribe());
        let task_watcher = app.tasks.start();
        let term_watcher = tokio::spawn(crate::terminology_import::watch(app.clone()));
        tracing::info!(port, "Palboo 本地服务启动");
        let shutdown_app = app.clone();
        let shutdown_lifetime = host_lifetime.clone();
        let reload = backup.clone();
        let ipc = config_listener
            .as_ref()
            .map(|ipc| ipc.listener())
            .transpose()?;
        let mut closing = app.closing.subscribe();
        let ipc_router = router.clone();
        let serve_config = async move {
            if let Some(ipc) = ipc {
                axum::serve(ipc, ipc_router)
                    .with_graceful_shutdown(async move {
                        let _ = closing.wait_for(|v| *v).await;
                    })
                    .await?;
            }
            std::io::Result::Ok(())
        };
        let serve_web = axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            tokio::select! { _ = shutdown_app.shutdown.notified() => {}, _ = termination() => {}, _ = reload.restart.notified() => {} }
            shutdown_lifetime.begin_exit().await;
            shutdown_app.closing.send_replace(true);
        });
        let result = tokio::try_join!(async { serve_web.await }, serve_config).map(|_| ());
        app.closing.send_replace(true);
        let _ = icloud.await;
        watcher.abort();
        if let Some(watcher) = notice_cache {
            watcher.abort();
            let _ = watcher.await;
        }
        if let Some(watcher) = host_watcher {
            watcher.abort();
            let _ = watcher.await;
        }
        task_watcher.abort();
        term_watcher.abort();
        reader.abort();
        let _ = watcher.await;
        let _ = task_watcher.await;
        let _ = term_watcher.await;
        let _ = reader.await;
        disconnected = app.views.borrow().connection.status == "disconnected";
        let feedback = host_lifetime.begin_exit().await;
        app.stop_features().await;
        if feedback {
            crate::startup::phase("exit-tasks");
        }
        app.tasks.stop().await;
        if feedback {
            crate::startup::phase("exit-connection");
        }
        app.disconnect().await;
        let _ = chat_outline_watcher.await;
        if backup.pending.load(std::sync::atomic::Ordering::SeqCst) {
            reload_revision = [
                crate::backup::now().saturating_mul(1000),
                app.settings_revision
                    .load(std::sync::atomic::Ordering::SeqCst),
                app.model_control.lock().await.revision,
                app.surfaces.lock().await.revision,
            ]
            .into_iter()
            .max()
            .unwrap()
            .saturating_add(1);
            backup.finish().await;
            restored = true;
            continue;
        }
        if feedback {
            crate::startup::phase(if host_lifetime.host_still_exited().await {
                "exit-backend"
            } else {
                "exit-cancelled"
            });
        }
        if let Ok(current) = Runtime::read(&paths)
            && current.token == runtime.token
        {
            let _ = std::fs::remove_file(paths.runtime());
        }
        return result.context("Palboo 服务异常退出");
    }
}

async fn termination() {
    let mut sigterm = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .expect("signal handler");
    tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = sigterm.recv() => {} }
}

fn router(service: Service) -> Router {
    let api = Router::new()
        .route(
            "/backup",
            post(backup_command).layer(DefaultBodyLimit::max(crate::backup::HTTP_LIMIT)),
        )
        .route("/web-library", get(web_library).post(save_web_library))
        .route("/web-library/open", post(open_website))
        .route("/web-library/vaults", get(reader_vaults))
        .route("/web-library/reader", get(reader_destination))
        .route(
            "/web-library/choose-directory",
            post(choose_reader_directory),
        )
        .route("/features", post(features))
        .route("/workbench", post(workbench))
        .route("/grokbot/setup", post(grokbot_setup))
        .route("/terminology", get(terminology_state).post(terminology))
        .route(
            "/terminology/file",
            post(terminology_file)
                .layer(DefaultBodyLimit::max(crate::terminology_import::MAX_FILE)),
        )
        .route("/chat-archive", post(chat_archive))
        .route("/agent-delegation", get(agent_skill).post(save_agent_skill))
        .route(
            "/agent-delegation/master",
            get(agent_delegation_master).post(save_agent_delegation_master),
        )
        .route("/agent-delegation/plugin", post(install_agent_plugin))
        .route("/git/history", post(chat_git_history))
        .route("/surfaces", post(surfaces))
        .route("/progress/state", get(progress_state))
        .route("/progress/command", post(progress_command))
        .route("/tasks/state", get(tasks_state))
        .route("/tasks/command", post(tasks_command))
        .route("/state", get(state))
        .route("/host-fonts", get(host_font_catalog))
        .route("/host-fonts/{id}", get(host_font))
        .route("/app-mode", get(app_mode_status).post(app_mode_switch))
        .route(
            "/app-update",
            get(app_update_status).post(app_update_install),
        )
        .route("/app-update/check", post(app_update_check))
        .route(
            "/performance",
            get(performance_state).post(performance_update),
        )
        .route(
            "/development",
            get(development_status).post(development_report),
        )
        .route("/events", get(events))
        .route("/development/reveal", post(development_reveal))
        .route("/connect", post(connect))
        .route("/disconnect", post(disconnect))
        .route("/settings", get(settings).post(save_settings))
        .route("/settings/open", post(open_settings))
        .route("/settings/preview", post(save_settings_preview))
        .route("/settings/test", post(test_settings))
        .route("/settings/models", get(list_models))
        .route("/panel/state", post(panel_state))
        .route("/panel/open", post(panel_open))
        .route("/panel/close", post(close_panel))
        .route("/appearance", get(appearance).post(save_appearance))
        .route("/startup-progress", post(attach_startup_progress))
        .route("/panel/ready", post(panel_ready))
        .route("/panel/anchor", post(panel_anchor))
        .route("/panel/presented", post(panel_presented))
        .route("/panel/dock", post(panel_dock))
        .route("/panel/preferences", post(panel_preferences))
        .route("/panel/command", post(panel_command))
        .route("/panel/request", post(panel_request))
        .route("/model-control/state", get(model_control_state))
        .route("/model-control/refresh", post(model_control_refresh))
        .route("/model-control/apply", post(model_control_apply))
        .route(
            "/model-control/preferences",
            post(model_control_preferences),
        )
        .route("/model-control/open", post(model_control_open))
        .route("/model-control/close", post(model_control_close))
        .route("/model-control/window", get(model_control_window))
        .route("/model-control/displays", get(surface_displays))
        .route("/surfaces/displays", get(surface_displays))
        .route("/shutdown", post(shutdown))
        .route_layer(middleware::from_fn_with_state(service.clone(), authorize));
    Router::new()
        .nest("/api", api)
        .route("/", get(index))
        .route("/{*path}", get(asset))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .layer(middleware::from_fn_with_state(
            service.clone(),
            validate_host,
        ))
        .with_state(service)
}

async fn host_font_catalog() -> Json<Value> {
    let fonts = tokio::task::spawn_blocking(crate::host_fonts::list)
        .await
        .unwrap_or_default();
    Json(json!({ "fonts": fonts }))
}

async fn host_font(Path(id): Path<String>) -> Response {
    match tokio::task::spawn_blocking(move || crate::host_fonts::font(&id)).await {
        Ok(Some(bytes)) => (
            [
                (header::CONTENT_TYPE, "font/woff2"),
                (header::CACHE_CONTROL, "private, no-store"),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ],
            bytes.to_vec(),
        )
            .into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

fn same_origin(headers: &HeaderMap, port: u16) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else {
        return true;
    };
    origin.to_str().is_ok_and(|origin| {
        [
            format!("http://127.0.0.1:{port}"),
            format!("http://localhost:{port}"),
        ]
        .contains(&origin.to_owned())
    })
}

async fn validate_host(State(service): State<Service>, request: Request, next: Next) -> Response {
    let allowed = [
        format!("127.0.0.1:{}", service.port),
        format!("localhost:{}", service.port),
    ];
    if !request
        .headers()
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .is_some_and(|host| allowed.iter().any(|v| v == host))
    {
        return (StatusCode::FORBIDDEN, "Invalid host").into_response();
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert("x-content-type-options", "nosniff".parse().unwrap());
    headers.insert("referrer-policy", "no-referrer".parse().unwrap());
    headers.insert("content-security-policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'".parse().unwrap());
    response
}

async fn authorize(State(service): State<Service>, request: Request, next: Next) -> Response {
    let auth = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok());
    if !same_origin(request.headers(), service.port) {
        return (StatusCode::FORBIDDEN, Json(json!({"ok":false,"code":"foreign_origin","message":"请求来源不受信任，请从 Palboo 的本机页面操作。"}))).into_response();
    }
    if auth != Some(format!("Bearer {}", service.token).as_str()) {
        return (StatusCode::UNAUTHORIZED, Json(json!({"ok":false,"code":"unauthorized","message":"连接凭据已过期，请运行 palboo start 重新打开面板。"}))).into_response();
    }
    if service
        .backup
        .pending
        .load(std::sync::atomic::Ordering::SeqCst)
        && request.method() != axum::http::Method::GET
    {
        return (
            StatusCode::CONFLICT,
            Json(json!({"ok":false,"message":"正在恢复配置，请等待本地服务重新就绪"})),
        )
            .into_response();
    }
    next.run(request).await
}

async fn backup_command(
    State(service): State<Service>,
    Json(input): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        service
            .backup
            .request(service.app.paths.clone(), input)
            .await?,
    ))
}

async fn app_mode_status() -> Result<Json<Value>, ApiError> {
    Ok(Json(crate::app_mode::status(
        crate::assets::development().is_some(),
    )?))
}

async fn app_update_status() -> Result<Json<Value>, ApiError> {
    Ok(Json(
        crate::app_update::status(crate::assets::development().is_some()).await?,
    ))
}
async fn app_update_check() -> Result<Json<Value>, ApiError> {
    Ok(Json(
        crate::app_update::check(crate::assets::development().is_some()).await?,
    ))
}
async fn app_update_install(
    State(service): State<Service>,
    Json(update): Json<crate::app_update::Update>,
) -> Result<Json<Value>, ApiError> {
    let url = crate::assets::settings_url()
        .unwrap_or_else(|| format!("http://127.0.0.1:{}/#token={}", service.port, service.token));
    Ok(Json(
        crate::app_update::begin(
            &service.app.paths,
            update,
            crate::assets::development().is_some(),
            url,
        )
        .await?,
    ))
}
async fn app_mode_switch(
    State(service): State<Service>,
    Json(update): Json<crate::app_mode::Update>,
) -> Result<Json<Value>, ApiError> {
    let view = service.app.view();
    let development = crate::assets::development().is_some();
    let connection = if view.connection.status == "connected" {
        Some(json!({"endpoint":view.connection.endpoint,"targetId":view.connection.target_id}))
    } else {
        None
    };
    let return_url = crate::assets::settings_url()
        .unwrap_or_else(|| format!("http://127.0.0.1:{}/#token={}", service.port, service.token));
    Ok(Json(
        crate::app_mode::begin(
            update,
            if development {
                crate::app_mode::Mode::Development
            } else {
                crate::app_mode::Mode::Release
            },
            connection,
            return_url,
        )
        .await?,
    ))
}

async fn state(
    State(service): State<Service>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> impl IntoResponse {
    if query
        .get("refresh")
        .is_some_and(|value| value == "settings-appearance")
    {
        service.app.refresh_settings_appearance().await;
    }
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(public_view(service.app.view())),
    )
}

async fn performance_state(
    State(service): State<Service>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Json<Value> {
    Json(
        service
            .app
            .performance_state(query.get("sample").is_some_and(|v| v == "1"))
            .await,
    )
}
async fn performance_update(
    State(service): State<Service>,
    Json(patch): Json<crate::performance::Update>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.update_performance(patch).await?))
}

fn public_view(view: crate::state::View) -> Value {
    json!({"settingsUrl":crate::assets::settings_url(),"systemLanguage":crate::i18n::system_locale(),"version":view.version,"connection":view.connection,"model":view.model,"updatedAt":view.updated_at,
        "desktop":view.desktop,"configurationRevision":view.configuration_revision,
        "settingsAdvanced":view.panel_preferences.advanced(),"effectiveLifecyclePreview":view.panel_preferences.lifecycle_preview,
        "panelPreferences":view.panel_preferences,"panelTheme":view.panel_theme,"panelFontBase":view.panel_font_base,"panelTypography":view.panel_typography,"settingsAppearance":view.settings_appearance})
}

async fn attach_startup_progress(
    State(service): State<Service>,
    Json(value): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let file = value["file"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("缺少反馈路径"))?;
    crate::startup::attach(std::path::Path::new(file))?;
    let session = service
        .app
        .paths
        .root
        .parent()
        .map(|p| p.join("session.json"));
    let record: Value = session
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or(Value::Null);
    let supervisor = (record["runtime"].as_str() == service.app.paths.root.to_str())
        .then(|| record["supervisorPid"].as_u64())
        .flatten();
    Ok(Json(
        json!({"pid":std::process::id(),"supervisorPid":supervisor,
            "mode":if crate::assets::development().is_some() { "development" } else { "release" }}),
    ))
}

async fn settings(State(service): State<Service>) -> Json<Value> {
    Json(service.app.settings().await)
}

async fn web_library(State(service): State<Service>) -> Json<Value> {
    Json(service.app.web_library.snapshot())
}
async fn save_web_library(
    State(service): State<Service>,
    Json(input): Json<crate::web_library::Update>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.save_web_library(input).await?))
}
async fn open_website(
    State(service): State<Service>,
    Json(input): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        service
            .app
            .open_website(input["id"].as_str().unwrap_or(""))
            .await?,
    ))
}
async fn reader_destination(State(service): State<Service>) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        json!({"url":service.app.web_library.destination("obsidian")?}),
    ))
}
async fn reader_vaults(State(service): State<Service>) -> Json<Value> {
    Json(json!({"vaults":service.app.web_library.snapshot()["vaults"]}))
}
async fn choose_reader_directory(State(service): State<Service>) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        crate::web_library::choose_directory(&service.app.paths).await?,
    ))
}
pub(crate) fn reader_asset(path: &str) -> Response {
    let Some(asset) = Assets::get(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mime = if path.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if path.ends_with(".js") {
        "text/javascript; charset=utf-8"
    } else if path.ends_with(".css") {
        "text/css; charset=utf-8"
    } else {
        "application/octet-stream"
    };
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Body::from(asset.data),
    )
        .into_response()
}

async fn open_settings(
    State(service): State<Service>,
    Json(input): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        service
            .app
            .open_settings_in_host(input["section"].as_str())
            .await?,
    ))
}
async fn save_settings(
    State(service): State<Service>,
    Json(patch): Json<crate::settings::Update>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.save_settings(patch).await?))
}
async fn test_settings(State(service): State<Service>) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.test_settings().await?))
}
async fn list_models(State(service): State<Service>) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.list_models().await?))
}

async fn events(State(service): State<Service>) -> impl IntoResponse {
    service.app.refresh_settings_appearance().await;
    let mut closing = service.app.closing.subscribe();
    let stream = WatchStream::new(service.app.views.subscribe())
        .map(|view| {
            Ok::<_, Infallible>(
                Event::default()
                    .event("state")
                    .json_data(public_view(view))
                    .expect("serializable view"),
            )
        })
        .take_until(async move {
            let already_closed = *closing.borrow();
            if !already_closed {
                let _ = closing.changed().await;
            }
        });
    Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(10))
            .text("ping"),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Connect {
    endpoint: Option<String>,
    target_id: Option<String>,
}
async fn connect(
    State(service): State<Service>,
    Json(request): Json<Connect>,
) -> Result<Json<Value>, ApiError> {
    service
        .app
        .connect(request.endpoint, request.target_id)
        .await?;
    Ok(Json(json!({"ok":true})))
}
async fn disconnect(State(service): State<Service>) -> Json<Value> {
    service.app.disconnect().await;
    Json(json!({"ok":true}))
}

async fn shutdown(State(service): State<Service>) -> Json<Value> {
    service.app.shutdown.notify_one();
    Json(json!({"ok":true}))
}

async fn panel_state(
    State(service): State<Service>,
    Json(input): Json<crate::panel::Input>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.panel_snapshot(&input).await?))
}
async fn panel_open(State(service): State<Service>) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.open_panel().await?))
}
async fn panel_ready(
    State(service): State<Service>,
    Json(input): Json<crate::panel::Input>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.ready_panel(&input).await?))
}
async fn panel_anchor(
    State(service): State<Service>,
    Json(input): Json<crate::panel::Input>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.panel_anchor(&input).await?))
}
async fn panel_presented(
    State(service): State<Service>,
    Json(input): Json<crate::panel::Input>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.presented_panel(&input).await?))
}
async fn panel_dock(
    State(service): State<Service>,
    Json(input): Json<crate::panel::Input>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.dock_panel(&input).await?))
}
async fn panel_preferences(
    State(service): State<Service>,
    Json(input): Json<crate::panel::Input>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.save_panel_preferences(&input).await?))
}
async fn panel_command(
    State(service): State<Service>,
    Json(input): Json<crate::panel::Input>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.panel_command(&input).await?))
}
async fn panel_request(
    State(service): State<Service>,
    Json(input): Json<crate::panel::Input>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.panel_request(&input).await?))
}

// Only debug builds with an explicit resource snapshot expose development telemetry.
async fn development_report(State(service): State<Service>, Json(value): Json<Value>) -> Response {
    if crate::assets::development().is_none() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let surface = value["surface"]
        .as_str()
        .filter(|s| ["desktop", "edge"].contains(s));
    let report = json!({
        "updatedAt":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs(),
        "board":value["board"].as_array().map(|rows| rows.iter().take(4).map(|row| row.as_array().map(|values| values.iter().take(4).map(|v| v.as_f64()).collect::<Vec<_>>())).collect::<Vec<_>>()),
        "model":value["model"].as_array().map(|rows| rows.iter().take(6).map(|row| row.as_array().map(|values| values.iter().take(4).map(|v| v.as_f64()).collect::<Vec<_>>())).collect::<Vec<_>>()),
        "displayGeometry":value["displayGeometry"].as_array().map(|rows| rows.iter().take(3).map(|row| row.as_array().map(|values| values.iter().take(4).map(|v| v.as_f64()).collect::<Vec<_>>())).collect::<Vec<_>>()),
        "revision": value["revision"].as_str().unwrap_or("").chars().take(64).collect::<String>(),
        "instance": value["instance"].as_str().unwrap_or("").chars().take(128).collect::<String>(),
        "roots": value["roots"].as_u64(), "styles": value["styles"].as_u64(),
        "styleBytes": value["styleBytes"].as_u64(), "native": value["native"].as_bool(),
        "nativeGlass": value["nativeGlass"].as_bool(),
        "material": value["material"].as_str().filter(|s| matches!(*s,"matte"|"frosted"|"native-glass"|"native-frosted")),
        "layout": value["layout"].as_array().map(|rows| rows.iter().take(7).map(|row| row.as_array().map(|values| values.iter().take(6).map(|v| v.as_f64()).collect::<Vec<_>>())).collect::<Vec<_>>()),
    });
    match write_private(
        &service.app.paths.root.join(
            surface
                .map(|s| format!("development-{s}.json"))
                .unwrap_or("development.json".into()),
        ),
        &serde_json::to_vec(&report).unwrap(),
    ) {
        Ok(()) => Json(json!({"ok":true})).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}
async fn development_status(State(service): State<Service>) -> Response {
    let Some(dev) = crate::assets::development() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !service.app.appearance().await.detached {
        let mut report = if let Some(client) = service.app.desktop_client().await {
            client
                .evaluate(dev.probe.clone())
                .await
                .unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        if report.is_object() {
            for surface in ["desktop", "edge"] {
                let value = std::fs::read(
                    service
                        .app
                        .paths
                        .root
                        .join(format!("development-{surface}.json")),
                )
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .unwrap_or(Value::Null);
                report[surface] = value;
            }
        }
        return Json(report).into_response();
    }
    let report = std::fs::read(service.app.paths.root.join("development.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .unwrap_or(Value::Null);
    Json(report).into_response()
}

async fn development_reveal(State(service): State<Service>) -> Result<Response, ApiError> {
    if crate::assets::development().is_none() {
        return Ok(StatusCode::NOT_FOUND.into_response());
    }
    let pid = service.app.reveal_panel().await?;
    Ok(Json(json!({"ok":true,"pid":pid})).into_response())
}

async fn model_control_state(
    State(service): State<Service>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    if query.get("scope").is_some_and(|scope| scope == "switch") {
        let enabled = service.app.model_control.lock().await.preferences.enabled;
        return Ok(Json(json!({ "preferences": { "enabled": enabled } })));
    }
    Ok(Json(service.app.model_control_state(false).await?))
}
async fn model_control_refresh(State(service): State<Service>) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.model_control_state(true).await?))
}
async fn model_control_apply(
    State(service): State<Service>,
    headers: HeaderMap,
    Json(command): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let _guard = service.app.feature_operation.lock_action("model").await?;
    if let Some(lease) = headers.get("x-model-control-lease") {
        service
            .app
            .validate_model_edge(lease.to_str().unwrap_or(""))
            .await?;
    }
    Ok(Json(service.app.model_control_apply(command).await?))
}
async fn model_control_preferences(
    State(service): State<Service>,
    headers: HeaderMap,
    Json(patch): Json<Value>,
) -> Response {
    if let Some(lease) = headers.get("x-model-control-lease")
        && let Err(error) = service
            .app
            .validate_model_edge(lease.to_str().unwrap_or(""))
            .await
    {
        return ApiError::from(error).into_response();
    }
    match service.app.model_control_preferences(patch).await {
        Ok(value) => Json(value).into_response(),
        Err(error) if error.to_string() == "model_control_conflict" => (
            StatusCode::CONFLICT,
            Json(json!({"ok":false,"message":"模型控制设置已更新，请刷新后重试"})),
        )
            .into_response(),
        Err(error) => ApiError::from(error).into_response(),
    }
}
async fn model_control_open(State(service): State<Service>) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.open_model_control().await?))
}
async fn model_control_close(State(service): State<Service>) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.close_model_control().await?))
}
async fn surface_displays() -> Result<Json<Value>, ApiError> {
    Ok(Json(crate::edge_window::display_options()?))
}
async fn model_control_window(
    State(service): State<Service>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Json<Value> {
    Json(
        service
            .app
            .model_control_window(query.get("lease").map(String::as_str).unwrap_or(""))
            .await,
    )
}
async fn index() -> Response {
    static_asset("index.html")
}
async fn asset(Path(path): Path<String>) -> Response {
    if let Some(dev) = crate::assets::development() {
        let resource = match path.as_str() {
            "feature.html" if !dev.feature_html.is_empty() => {
                Some(("text/html; charset=utf-8", dev.feature_html.clone()))
            }
            "feature-dev.js" if !dev.feature_script.is_empty() => {
                Some(("text/javascript; charset=utf-8", dev.feature_script.clone()))
            }
            "panel" => Some(("text/html; charset=utf-8", dev.html.clone())),
            "panel.js" => Some(("text/javascript; charset=utf-8", dev.script.clone())),
            "panel-boot.js" => Some(("text/javascript; charset=utf-8", dev.boot.clone())),
            "dev-client.js" => Some(("text/javascript; charset=utf-8", dev.client.clone())),
            "dev-state.json" => Some((
                "application/json",
                json!({"revision":dev.revision,"page":dev.page,"feature":dev.feature_revision})
                    .to_string(),
            )),
            _ => None,
        };
        if let Some((kind, body)) = resource {
            return ([(header::CONTENT_TYPE, kind)], body).into_response();
        }
    }
    if path == "model-control" {
        return panel_asset(
            "text/html; charset=utf-8",
            "<!doctype html><meta charset=utf-8><script>location.replace('/'+location.hash)</script><a href=/>打开设置</a>",
        );
    }
    if path == "panel" {
        return panel_asset(
            "text/html; charset=utf-8",
            include_str!("../ui/surfaces/desktop/legacy/index.html"),
        );
    }
    if path == "panel.js" {
        return panel_asset("text/javascript; charset=utf-8", crate::cdp::PANEL_SCRIPT);
    }
    if path == "panel-boot.js" {
        return panel_asset(
            "text/javascript; charset=utf-8",
            include_str!("../ui/surfaces/desktop/legacy/boot.js"),
        );
    }
    static_asset(&path)
}
fn panel_asset(content_type: &str, content: &'static str) -> Response {
    ([(header::CONTENT_TYPE, content_type)], content).into_response()
}
fn static_asset(path: &str) -> Response {
    let Some(file) = Assets::get(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let content_type = if path.ends_with(".html") {
        "text/html; charset=utf-8"
    } else if path.ends_with(".js") {
        "text/javascript; charset=utf-8"
    } else if path.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if path.ends_with(".svg") {
        "image/svg+xml"
    } else {
        "application/octet-stream"
    };
    (
        [(header::CONTENT_TYPE, content_type)],
        Body::from(file.data),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn embedded_web_responses_share_asset_bytes_and_preserve_route_headers() {
        for path in Assets::iter() {
            let asset = Assets::get(&path).unwrap();
            for (is_reader, response) in [(true, reader_asset(&path)), (false, static_asset(&path))]
            {
                assert_eq!(response.status(), StatusCode::OK, "{path}");
                assert_eq!(
                    response
                        .headers()
                        .get(header::CACHE_CONTROL)
                        .map(|v| v.to_str().unwrap()),
                    is_reader.then_some("no-store")
                );
                let body = axum::body::to_bytes(response.into_body(), asset.data.len())
                    .await
                    .unwrap();
                assert!(body.as_ref() == asset.data.as_ref(), "{path}");
                if let std::borrow::Cow::Borrowed(original) = &asset.data
                    && !original.is_empty()
                {
                    assert_eq!(body.as_ptr(), original.as_ptr(), "asset was copied: {path}");
                }
            }
        }
        for response in [
            reader_asset("no-such-fixture"),
            static_asset("no-such-fixture"),
        ] {
            assert_eq!(response.status(), StatusCode::NOT_FOUND);
        }
    }

    use tower::ServiceExt;
    #[tokio::test]
    async fn progress_routes_hold_an_independent_revision_and_reject_legacy_writers() {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(Some(dir.path().into())).unwrap();
        let app = App::new(paths.clone(), Default::default(), None, false);
        let api = router(Service {
            app: app.clone(),
            token: "fixture".into(),
            port: 47831,
            backup: Arc::new(crate::backup::Coordinator::default()),
        });
        let request = |path: &'static str, token: &'static str, body: Option<Value>| {
            let api = api.clone();
            async move {
                let req = Request::builder()
                    .uri(path)
                    .method(if body.is_some() { "POST" } else { "GET" })
                    .header("host", "127.0.0.1:47831")
                    .header("authorization", format!("Bearer {token}"))
                    .header("content-type", "application/json")
                    .body(Body::from(body.map(|v| v.to_string()).unwrap_or_default()))
                    .unwrap();
                let response =
                    tokio::time::timeout(std::time::Duration::from_secs(2), api.oneshot(req))
                        .await
                        .unwrap()
                        .unwrap();
                let status = response.status();
                let bytes = axum::body::to_bytes(response.into_body(), 64000)
                    .await
                    .unwrap();
                (status, serde_json::from_slice::<Value>(&bytes).unwrap())
            }
        };
        let state_path = "/api/progress/state";
        let cmd_path = "/api/progress/command";
        let unauthorized = request(state_path, "other", None).await;
        assert_eq!(unauthorized.0, StatusCode::UNAUTHORIZED);
        let board_before = app.tasks.state().await;
        // A slow EventKit read can hold this lock; local progress must still be available.
        let board = app.tasks.inner.lock().await;
        assert_eq!(
            request(state_path, "fixture", None).await,
            (StatusCode::OK, json!({"scope":null,"revision":0,"runs":[]}))
        );
        let run = uuid::Uuid::new_v4().to_string();
        let thread = uuid::Uuid::new_v4().to_string();
        let report = json!({"action":"report","report":{"runId":run,"threadId":thread,"module":"review",
            "title":"核验","goal":"测试进度","step":"阅读","status":"running","next":"检查两项"}});
        let goal_database = dir.path().join("goals_1.sqlite");
        app.tasks.progress.use_test_goals(goal_database.clone());
        let no_goal = request(cmd_path, "fixture", Some(report.clone())).await;
        assert_eq!(no_goal.0, StatusCode::BAD_REQUEST);
        crate::tasks::goal::test_goal(&goal_database, &thread, &run, "active");
        let (status, receipt) = request(cmd_path, "fixture", Some(report.clone())).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(receipt["id"], run);
        assert_eq!(
            request(cmd_path, "fixture", Some(report.clone())).await.1,
            receipt
        );
        assert_eq!(
            request(state_path, "fixture", None).await.1["runs"],
            json!([])
        );
        crate::chat_project::tests::attach(&app, dir.path(), &thread).await;
        let current = request(state_path, "fixture", None).await.1;
        assert_eq!(current["runs"][0]["runId"], run);
        let guidance = json!({"action":"set-guidance","scope":current["scope"],"revision":receipt["revision"],"runId":run,
            "moduleId":"review","guidance":"先检查一项","deferred":true});
        let (first, second) = tokio::join!(
            request(cmd_path, "fixture", Some(guidance.clone())),
            request(cmd_path, "fixture", Some(guidance))
        );
        assert!(
            (first.0 == StatusCode::OK && second.0 == StatusCode::BAD_REQUEST)
                || (second.0 == StatusCode::OK && first.0 == StatusCode::BAD_REQUEST)
        );
        let latest = request(state_path, "fixture", None).await.1;
        assert_eq!(
            latest,
            if first.0 == StatusCode::OK {
                first.1
            } else {
                second.1
            }
        );
        assert_eq!(
            latest["runs"][0]["modules"][0]["next"],
            json!({"title":"先检查一项","edited":true,"deferred":true})
        );
        let replay = request(cmd_path, "fixture", Some(report)).await;
        assert_eq!(replay.1["modules"], latest["runs"][0]["modules"]);
        let get = json!({"action":"status","threadId":thread,"runId":run});
        assert_eq!(
            request(cmd_path, "fixture", Some(get.clone())).await.1["modules"],
            replay.1["modules"]
        );
        let mut other = get;
        other["threadId"] = json!(uuid::Uuid::new_v4().to_string());
        assert_eq!(
            request(cmd_path, "fixture", Some(other)).await.0,
            StatusCode::BAD_REQUEST
        );
        drop(board);
        for legacy in [
            json!({"op":"syncProgress","id":run,"threadId":thread}),
            json!({"op":"progress","revision":1}),
            json!({"op":"progressGuidance","revision":1}),
            json!({"op":"modules","progressSyncEnabled":true,"revision":1}),
        ] {
            assert_eq!(
                request("/api/tasks/command", "fixture", Some(legacy))
                    .await
                    .0,
                StatusCode::BAD_REQUEST
            );
        }
        assert_eq!(app.tasks.state().await, board_before);
        assert!(!paths.root.join("tasks.json").exists());
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(paths.root.join("progress.json"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }

    #[tokio::test]
    async fn switch_scope_reads_only_the_local_bit_across_host_and_operation_states() {
        let dir = tempfile::tempdir().unwrap();
        let app = App::new(
            Paths::new(Some(dir.path().into())).unwrap(),
            Default::default(),
            None,
            false,
        );
        let api = router(Service {
            app: app.clone(),
            token: "fixture".into(),
            port: 47831,
            backup: Arc::new(crate::backup::Coordinator::default()),
        });
        // A request that attempts to read the desktop session cannot finish while this is held.
        let _host = app.hold_desktop_session().await;
        let operation = app.model_control.lock().await.operation.clone();
        for enabled in [false, true] {
            for revision in [0, 7] {
                {
                    let mut local = app.model_control.lock().await;
                    local.preferences.enabled = enabled;
                    local.revision = revision;
                }
                for busy in [false, true] {
                    let _active = if busy {
                        Some(operation.lock().await)
                    } else {
                        None
                    };
                    for (token, status) in [
                        ("fixture", StatusCode::OK),
                        ("other", StatusCode::UNAUTHORIZED),
                    ] {
                        let request = Request::builder()
                            .uri("/api/model-control/state?scope=switch")
                            .header("host", "127.0.0.1:47831")
                            .header("authorization", format!("Bearer {token}"))
                            .body(Body::empty())
                            .unwrap();
                        let response = tokio::time::timeout(
                            std::time::Duration::from_secs(2),
                            api.clone().oneshot(request),
                        )
                        .await
                        .expect("switch read waited for the desktop session")
                        .unwrap();
                        assert_eq!(response.status(), status);
                        if status == StatusCode::OK {
                            let bytes = axum::body::to_bytes(response.into_body(), 4096)
                                .await
                                .unwrap();
                            assert_eq!(
                                serde_json::from_slice::<Value>(&bytes).unwrap(),
                                json!({"preferences":{"enabled":enabled}})
                            );
                        }
                        let local = app.model_control.lock().await;
                        assert_eq!(
                            (local.revision, local.preferences.enabled),
                            (revision, enabled)
                        );
                    }
                }
            }
        }
        assert!(!app.paths.root.join("model-control.json").exists());
    }

    #[tokio::test]
    async fn host_fonts_require_authentication_and_reject_unknown_ids() {
        let temp = tempfile::tempdir().unwrap();
        let app = App::new(
            Paths::new(Some(temp.path().into())).unwrap(),
            Default::default(),
            None,
            false,
        );
        let router = router(Service {
            app,
            token: "test-token".into(),
            port: 47831,
            backup: Arc::new(crate::backup::Coordinator::default()),
        });
        for (path, token, status) in [
            ("/api/host-fonts", "wrong", StatusCode::UNAUTHORIZED),
            (
                "/api/host-fonts/openai-sans-regular",
                "wrong",
                StatusCode::UNAUTHORIZED,
            ),
            (
                "/api/host-fonts/unknown.woff2",
                "test-token",
                StatusCode::NOT_FOUND,
            ),
        ] {
            let response = router
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(path)
                        .header("host", "127.0.0.1:47831")
                        .header("authorization", format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), status, "{path}");
        }
    }
    #[tokio::test]
    async fn terminology_upload_is_authenticated_opaque_and_route_bounded() {
        let temp = tempfile::tempdir().unwrap();
        let app = App::new(
            Paths::new(Some(temp.path().into())).unwrap(),
            Default::default(),
            None,
            false,
        );
        let router = router(Service {
            app: app.clone(),
            token: "test-token".into(),
            port: 47831,
            backup: Arc::new(crate::backup::Coordinator::default()),
        });
        for (token, size, status) in [
            ("wrong", 10, StatusCode::UNAUTHORIZED),
            ("test-token", 70_000, StatusCode::OK),
            ("test-token", 8_000_001, StatusCode::PAYLOAD_TOO_LARGE),
        ] {
            let response = router
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/terminology/file?name=opaque.pdf")
                        .header("host", "127.0.0.1:47831")
                        .header("authorization", format!("Bearer {token}"))
                        .header("content-type", "application/octet-stream")
                        .body(Body::from(vec![0xff; size]))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), status);
        }
        let state = crate::terminology::command(&app, json!({"action":"state"}))
            .await
            .unwrap();
        assert_eq!(state["imports"]["jobs"].as_array().unwrap().len(), 1);
        assert_eq!(state["imports"]["jobs"][0]["status"], "queued");
        assert!(state["entries"].as_array().unwrap().is_empty());
        assert_eq!(app.settings().await["terminologyImportsPending"], true);
    }
    #[tokio::test]
    async fn reveal_requires_authentication_and_development_assets() {
        let temp = tempfile::tempdir().unwrap();
        let app = App::new(
            Paths::new(Some(temp.path().into())).unwrap(),
            Default::default(),
            None,
            false,
        );
        let router = router(Service {
            app,
            token: "test-token".into(),
            port: 47831,
            backup: Arc::new(crate::backup::Coordinator::default()),
        });
        for (token, expected) in [
            ("wrong-token", StatusCode::UNAUTHORIZED),
            ("test-token", StatusCode::NOT_FOUND),
        ] {
            let response = router
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/development/reveal")
                        .header("host", "127.0.0.1:47831")
                        .header("authorization", format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), expected);
        }
    }
    #[tokio::test]
    async fn model_control_routes_enforce_auth_and_preference_revision() {
        let temp = tempfile::tempdir().unwrap();
        let app = App::new(
            Paths::new(Some(temp.path().into())).unwrap(),
            Default::default(),
            None,
            false,
        );
        let router = router(Service {
            app,
            token: "test-token".into(),
            port: 47831,
            backup: Arc::new(crate::backup::Coordinator::default()),
        });
        for route in [
            "state",
            "refresh",
            "apply",
            "preferences",
            "open",
            "close",
            "window",
        ] {
            let response = router
                .clone()
                .oneshot(
                    Request::builder()
                        .method(if ["state", "window"].contains(&route) {
                            "GET"
                        } else {
                            "POST"
                        })
                        .uri(format!("/api/model-control/{route}"))
                        .header("host", "127.0.0.1:47831")
                        .header("content-type", "application/json")
                        .body(Body::from("{}"))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{route}");
        }
        for expected in [StatusCode::OK, StatusCode::CONFLICT] {
            let response = router
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/model-control/preferences")
                        .header("host", "127.0.0.1:47831")
                        .header("authorization", "Bearer test-token")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            r#"{"revision":1,"patch":{"pinned":["fixture"]}}"#,
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), expected);
        }
    }
    #[tokio::test]
    async fn removed_operations_are_not_executable_http_routes() {
        let temp = tempfile::tempdir().unwrap();
        let app = App::new(
            Paths::new(Some(temp.path().into())).unwrap(),
            Default::default(),
            None,
            false,
        );
        let router = router(Service {
            app,
            token: "test-token".into(),
            port: 47831,
            backup: Arc::new(crate::backup::Coordinator::default()),
        });
        for path in [
            "select-message",
            "navigate",
            "stepwise",
            "cancel",
            "fill",
            "appearance/theme",
        ] {
            let response = router
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(format!("/api/{path}"))
                        .header("host", "127.0.0.1:47831")
                        .header("authorization", "Bearer test-token")
                        .header("content-type", "application/json")
                        .body(Body::from("{}"))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED, "{path}");
        }
    }

    #[tokio::test]
    async fn protects_local_api_against_missing_tokens_foreign_origins_and_hosts() {
        let temp = tempfile::tempdir().unwrap();
        let app = App::new(
            Paths::new(Some(temp.path().into())).unwrap(),
            Default::default(),
            None,
            false,
        );
        let router = router(Service {
            app,
            token: "test-token".into(),
            port: 47831,
            backup: Arc::new(crate::backup::Coordinator::default()),
        });
        for (host, origin, token, expected) in [
            ("127.0.0.1:47831", None, None, 401),
            (
                "127.0.0.1:47831",
                Some("https://example.com"),
                Some("test-token"),
                403,
            ),
            ("attacker.example:47831", None, Some("test-token"), 403),
            (
                "127.0.0.1:47831",
                Some("http://127.0.0.1:47831"),
                Some("test-token"),
                200,
            ),
        ] {
            let mut request = Request::builder().uri("/api/state").header("host", host);
            if let Some(origin) = origin {
                request = request.header("origin", origin);
            }
            if let Some(token) = token {
                request = request.header("authorization", format!("Bearer {token}"));
            }
            let response = router
                .clone()
                .oneshot(request.body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status().as_u16(), expected);
        }
    }
}

async fn appearance(State(service): State<Service>) -> Json<crate::panel::Preferences> {
    Json(service.app.appearance().await)
}
#[derive(serde::Deserialize)]
struct SettingsPreview {
    page: String,
    expanded: bool,
}

async fn save_settings_preview(
    State(service): State<Service>,
    Json(input): Json<SettingsPreview>,
) -> Result<Json<Value>, ApiError> {
    service
        .app
        .save_settings_preview(input.page, input.expanded)
        .await?;
    Ok(Json(json!({"ok":true})))
}

async fn save_appearance(
    State(service): State<Service>,
    Json(input): Json<Value>,
) -> Result<Json<crate::panel::Preferences>, ApiError> {
    Ok(Json(service.app.save_appearance(input).await?))
}
async fn close_panel(State(service): State<Service>) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.close_panel().await?))
}

async fn progress_state(State(service): State<Service>) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        crate::chat_project::progress(&service.app, None, None).await?,
    ))
}
async fn progress_command(
    State(service): State<Service>,
    Json(command): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    if command["action"] == "set-guidance" {
        return Ok(Json(
            crate::chat_project::progress(&service.app, None, Some(command)).await?,
        ));
    }
    Ok(Json(service.app.tasks.progress.command(command).await?))
}

async fn tasks_state(State(service): State<Service>) -> Json<Value> {
    Json(service.app.tasks.state().await)
}
async fn tasks_command(
    State(service): State<Service>,
    Json(command): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.task_command(command).await?))
}

async fn surfaces(
    State(service): State<Service>,
    Json(input): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.surface_request(input).await?))
}
async fn grokbot_setup(
    State(service): State<Service>,
    Json(input): Json<crate::features::bot_setup::Request>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        crate::features::bot_setup::request(&service.app.paths, input).await?,
    ))
}

async fn workbench(
    State(service): State<Service>,
    Json(command): Json<crate::features::workbench::Command>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.workbench(command).await?))
}

async fn features(
    State(service): State<Service>,
    Json(input): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(service.app.feature_request(input).await?))
}

async fn chat_git_history(
    State(service): State<Service>,
    axum::extract::RawQuery(query): axum::extract::RawQuery,
    input: Result<Json<crate::chat_git::Input>, axum::extract::rejection::JsonRejection>,
) -> (StatusCode, Json<Value>) {
    let value = match input {
        Ok(Json(input)) if query.unwrap_or_default().is_empty() => {
            crate::chat_git::read(&service.app, None, input).await
        }
        _ => crate::chat_git::invalid_request(),
    };
    let status = match (value["status"].as_str(), value["code"].as_str()) {
        (_, Some("invalid_request")) => StatusCode::BAD_REQUEST,
        (Some("unavailable"), _) => StatusCode::SERVICE_UNAVAILABLE,
        _ => StatusCode::OK,
    };
    (status, Json(value))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PanelPluginSetup {
    owner: String,
    setup: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PluginInstallRequest {
    panel: Option<PanelPluginSetup>,
}

async fn install_agent_plugin(
    State(service): State<Service>,
    input: Option<Json<PluginInstallRequest>>,
) -> Result<Json<crate::agent_skill::Status>, ApiError> {
    if let Some(panel) = input.and_then(|Json(request)| request.panel) {
        service
            .app
            .validate_plugin_setup(&panel.owner, &panel.setup)
            .await?;
    }
    crate::agent_plugin::manage(true).await?;
    agent_skill().await
}

async fn agent_skill() -> Result<Json<crate::agent_skill::Status>, ApiError> {
    Ok(Json(crate::agent_skill::read().await?))
}

async fn save_agent_skill(
    Json(update): Json<crate::agent_skill::Update>,
) -> Result<Json<crate::agent_skill::Status>, ApiError> {
    Ok(Json(crate::agent_skill::save(update).await?))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct AgentDelegationMaster {
    enabled: bool,
}

async fn agent_delegation_master() -> Result<Json<AgentDelegationMaster>, ApiError> {
    Ok(Json(AgentDelegationMaster {
        enabled: crate::agent_skill::master_enabled()?,
    }))
}

async fn save_agent_delegation_master(
    State(service): State<Service>,
    Json(update): Json<AgentDelegationMaster>,
) -> Result<Json<AgentDelegationMaster>, ApiError> {
    crate::agent_skill::save_master(update.enabled)?;
    service.app.refresh_local_availability(true).await;
    agent_delegation_master().await
}

async fn chat_archive(
    State(service): State<Service>,
    Json(input): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        crate::chat_archive::command(&service.app, input).await?,
    ))
}
async fn terminology(
    State(service): State<Service>,
    Json(input): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        crate::terminology::command(&service.app, input).await?,
    ))
}

#[derive(Deserialize)]
struct TerminologyFile {
    name: String,
}
async fn terminology_file(
    State(service): State<Service>,
    Query(file): Query<TerminologyFile>,
    bytes: Bytes,
) -> Result<Json<Value>, ApiError> {
    {
        let _guard = service.app.terminology_operation.lock().await;
        crate::terminology_import::upload(&service.app.paths.root, &file.name, &bytes)?;
    }
    service
        .app
        .sync_desktop_settings(&json!({"terminologyImportsPending":true}))
        .await;
    Ok(Json(
        crate::terminology::command(&service.app, json!({"action":"state"})).await?,
    ))
}

async fn terminology_state(State(service): State<Service>) -> Result<Json<Value>, ApiError> {
    Ok(Json(
        crate::terminology::command(&service.app, json!({"action":"state"})).await?,
    ))
}
