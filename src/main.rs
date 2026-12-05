// [INPUT]: CLI 参数以及 config/lifecycle/server/panel_window/model_control/tasks/tasks_cli/backup 模块。
// [OUTPUT]: palboo 命令分发、任务和配置 CLI 的活动运行模式选择；模式交接/手动更新使用独立短期 worker；launch --host-only 供开发入口仅准备宿主。
// [POS]: 独立可执行文件入口，区分后台和窗口子进程。
// [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md。

mod agent_cli;
mod agent_plugin;
mod agent_plugin_rpc;
mod agent_skill;
mod app_mode;
mod app_transition;
mod app_update;
mod assets;
mod backup;
mod brand;
mod cdp;
mod chat_archive;
mod chat_git;
mod chat_outline;
mod chat_project;
mod config;
mod config_cli;
mod directions;
mod directory_picker;
mod edge_window;
mod feature_window;
mod features;
mod git_history;
mod host;
mod host_fonts;
mod host_launch;
mod host_lifetime;
mod i18n;
mod jev;
mod lifecycle;
mod model;
mod model_control;
mod model_requests;
mod native_backdrop;
mod notice_cache;
mod panel;
mod panel_window;
mod performance;
mod prompt_enhancement;
mod reader;
mod requests;
mod server;
mod settings;
mod settings_navigation;
mod startup;
mod state;
#[cfg(test)]
mod stepwise_tests;
mod surfaces;
mod tasks;
mod tasks_cli;
mod terminology;
mod terminology_import;
mod terminology_lookup;
mod web_library;
mod window_process;

use anyhow::Result;
use clap::{Parser, Subcommand};
use std::path::PathBuf;

#[derive(Parser)]
#[command(name = "palboo", version, about = "Codex 桌面浮窗与网页配置")]
struct Cli {
    /// 要求程序支持原生桌面启动；旧版本在执行命令前拒绝该参数。
    #[arg(long, global = true, hide = true)]
    native_desktop: bool,
    #[arg(long, global = true, help = "本工具数据目录，不影响 CODEX_HOME")]
    data_dir: Option<PathBuf>,
    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Subcommand)]
enum Commands {
    #[command(about = "安装、更新或查看当前 Codex 的 Palboo 插件")]
    Plugin {
        #[command(subcommand)]
        command: agent_plugin::Action,
    },
    #[command(about = "派活给本机 Agent 或按需读取旧会话", disable_help_flag = true)]
    Agent {
        #[arg(allow_hyphen_values = true, trailing_var_arg = true)]
        args: Vec<std::ffi::OsString>,
    },
    #[command(about = "本地配置备份、恢复及开发／正式环境复制")]
    Backup {
        #[command(subcommand)]
        command: backup::cli::Command,
    },
    #[command(about = "统一 App 的运行模式与开发来源")]
    AppMode {
        #[command(subcommand)]
        command: app_mode::Command,
    },
    #[command(hide = true)]
    AppUpdateWorker {
        #[arg(long)]
        request: PathBuf,
    },
    #[command(about = "查询、预览和修改本机配置（JSON），不自动启动后台")]
    Config {
        #[command(subcommand)]
        command: config_cli::Command,
    },
    #[command(about = "查询、添加、切换和同步本地大纲任务")]
    Tasks {
        #[arg(long, global = true, help = "以 JSON 格式输出结果")]
        json: bool,
        #[command(subcommand)]
        command: tasks_cli::Command,
    },
    #[command(hide = true)]
    FeatureWindow {
        #[arg(long)]
        feature: String,
        #[arg(long)]
        lease: String,
    },
    #[command(hide = true)]
    BoardWindow {
        #[arg(long)]
        lease: String,
    },
    #[command(about = "打开独立任务清单")]
    Board,
    #[command(about = "将胶囊弹出到桌面，复用后台与当前连接")]
    Popout,
    #[command(about = "在保存的呈现形式中打开模型快切，保留宿主当前任务")]
    ModelControl,
    #[command(hide = true)]
    EdgeWindow {
        #[arg(long)]
        lease: String,
    },
    #[command(hide = true)]
    PanelWindow {
        #[arg(long)]
        lease: String,
        #[arg(long)]
        activate: bool,
    },
    #[command(about = "启动后台并打开浏览器；已有服务时直接复用")]
    Start {
        #[arg(long, default_value_t = config::DEFAULT_PORT)]
        port: u16,
        #[arg(long)]
        cdp: Option<String>,
        #[arg(long)]
        no_open: bool,
        #[arg(long, hide = true)]
        allow_fixture: bool,
    },
    #[command(about = "在前台运行本地服务")]
    Serve {
        #[arg(long, default_value_t = config::DEFAULT_PORT)]
        port: u16,
        #[arg(long)]
        cdp: Option<String>,
        #[arg(long, hide = true)]
        allow_fixture: bool,
    },
    #[command(about = "查看服务、连接和生成状态")]
    Status,
    #[command(about = "停止本工具，保留桌面 Codex")]
    Stop,
    #[command(about = "检查程序路径、模型模式和调试端点")]
    Doctor {
        #[arg(long)]
        cdp: Option<String>,
    },
    #[command(about = "通过调试参数启动官方 Codex，可按设置重开无连接的宿主")]
    Launch {
        #[arg(
            long,
            conflicts_with = "isolated",
            help = "按启动设置询问或强制重开无调试连接的宿主"
        )]
        restart_running: bool,
        #[arg(
            long,
            conflicts_with = "isolated",
            help = "仅准备宿主并输出调试端点，不启动后台"
        )]
        host_only: bool,
        #[arg(long)]
        app: Option<PathBuf>,
        #[arg(long, help = "用本工具独立的桌面 profile 打开窗口")]
        isolated: bool,
        #[arg(long, help = "连接完成后不打开设置网页")]
        no_open: bool,
    },
    #[command(about = "校验并安装本地产物，保留配置和上一版本")]
    Update {
        #[arg(long)]
        from: PathBuf,
        #[arg(long)]
        sha256: String,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    config_cli::dispatch_development()?;
    let cli = Cli::parse();
    if let Some(Commands::Plugin { command }) = cli.command {
        match command {
            agent_plugin::Action::Install => agent_plugin::manage(true).await?,
            agent_plugin::Action::Update => agent_plugin::manage(false).await?,
            agent_plugin::Action::Status => {}
        }
        println!(
            "{}",
            serde_json::to_string(&agent_skill::settings(None).await?)?
        );
        return Ok(());
    }
    if let Some(Commands::Agent { args }) = cli.command {
        return agent_cli::run(args);
    }
    if let Some(Commands::Config { command }) = cli.command {
        return config_cli::run(cli.data_dir, command)
            .await
            .map_err(|error| {
                if error.is::<reqwest::Error>() {
                    config_cli::connection_error(error)
                } else {
                    error
                }
            });
    }
    let (paths, tasks_require_live) = match &cli.command {
        Some(Commands::Tasks { .. }) => tasks_cli::resolve_paths(cli.data_dir.clone())?,
        _ => (config::Paths::new(cli.data_dir)?, false),
    };
    i18n::set_language(&panel::Preferences::read(&paths).language);
    match cli.command.unwrap_or(Commands::Start {
        port: config::DEFAULT_PORT,
        cdp: None,
        no_open: false,
        allow_fixture: false,
    }) {
        Commands::AppMode { command } => app_mode::run(&paths, command).await,
        Commands::AppUpdateWorker { request } => app_update::worker(&request).await,
        Commands::Plugin { .. } | Commands::Agent { .. } | Commands::Config { .. } => {
            unreachable!()
        }
        Commands::Tasks { json, command } => {
            tasks_cli::run(&paths, command, json, tasks_require_live).await
        }
        Commands::Backup { command } => backup::cli::run(&paths, command).await,
        Commands::FeatureWindow { feature, lease } => {
            if feature == "directory-picker" {
                directory_picker::run(&paths, &lease)
            } else {
                feature_window::run(&paths, &feature, &lease)
            }
        }
        Commands::BoardWindow { lease } => tasks::window::run(&paths, &lease),
        Commands::Board => {
            lifecycle::start(&paths, config::DEFAULT_PORT, None, true, false).await?;
            lifecycle::Runtime::read(&paths)?
                .request("tasks/command", Some(serde_json::json!({"op":"open"})))
                .await?;
            Ok(())
        }
        Commands::EdgeWindow { lease } => edge_window::run(&paths, &lease),
        Commands::ModelControl => {
            lifecycle::start(&paths, config::DEFAULT_PORT, None, true, false).await?;
            lifecycle::Runtime::read(&paths)?
                .request("model-control/open", Some(serde_json::json!({})))
                .await?;
            Ok(())
        }
        Commands::Popout => {
            lifecycle::start(&paths, config::DEFAULT_PORT, None, true, false).await?;
            lifecycle::Runtime::read(&paths)?
                .request("panel/open", Some(serde_json::json!({})))
                .await?;
            println!("正在打开桌面胶囊；可在展开栏中收回 Codex。");
            Ok(())
        }
        Commands::PanelWindow { lease, activate } => panel_window::run(&paths, &lease, activate),
        Commands::Start {
            port,
            cdp,
            no_open,
            allow_fixture,
        } => lifecycle::start(&paths, port, cdp.as_deref(), no_open, allow_fixture).await,
        Commands::Serve {
            port,
            cdp,
            allow_fixture,
        } => {
            tracing_subscriber::fmt()
                .with_env_filter(
                    tracing_subscriber::EnvFilter::try_from_default_env()
                        .unwrap_or_else(|_| "palboo=info".into()),
                )
                .with_target(false)
                .init();
            server::serve(paths, port, cdp, allow_fixture).await
        }
        Commands::Status => lifecycle::status(&paths).await,
        Commands::Stop => lifecycle::stop(&paths).await,
        Commands::Doctor { cdp } => lifecycle::doctor(&paths, cdp).await,
        Commands::Launch {
            restart_running,
            host_only,
            app,
            isolated,
            no_open,
        } => lifecycle::launch(&paths, app, isolated, no_open, restart_running, host_only).await,
        Commands::Update { from, sha256 } => lifecycle::update(&paths, &from, &sha256).await,
    }
}
