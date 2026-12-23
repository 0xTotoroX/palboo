// [INPUT]: Stable settings-only snapshot from the manual exporter.
// [OUTPUT]: Version 2 field overlay containing only bounded choices, flags and dimensions.
// [POS]: Plaintext iCloud privacy boundary. Free text, URLs, paths, unknown fields and
// personal collection names may contain credentials even outside the secrets section.
// [PROTOCOL]: Update backup/AGENTS.md when changing this contract.
use super::archive::Archive;
use anyhow::Result;
use serde_json::{Value, json};

fn fields(source: &Value, scalars: &str, choices: &[(&str, &str)]) -> Value {
    let mut out = json!({});
    for key in scalars.split_whitespace() {
        let v = &source[key];
        if v.is_boolean() || v.is_number() {
            out[key] = v.clone();
        }
    }
    for (key, allowed) in choices {
        if let Some(s) = source[*key].as_str()
            && allowed.split_whitespace().any(|v| v == s)
        {
            out[*key] = s.into();
        }
    }
    out
}

fn dimensions(source: &Value, out: &mut Value, key: &str) {
    if source[key]
        .as_array()
        .is_some_and(|v| v.len() == 2 && v.iter().all(Value::is_u64))
    {
        out[key] = source[key].clone();
    }
}

fn layout(source: &Value) -> Result<Value> {
    let choices = &[
        ("placement", "sidebar overlay desktop edge"),
        ("returnPlacement", "sidebar overlay desktop edge"),
    ];
    let mut main = fields(&source["main"], "", choices);
    dimensions(&source["main"], &mut main, "size");
    for place in crate::surfaces::PLACEMENTS {
        if let Some(value) = source["main"]["layouts"].get(place) {
            main["layouts"][place] = value.clone();
        }
    }
    let mut features = json!({});
    for id in crate::features::IDS
        .into_iter()
        .chain(std::iter::once(crate::features::RETIRED_TASK_PROGRESS))
    {
        if let Some(prefs) = source["features"].get(id) {
            features[id] = fields(prefs, "", choices);
            dimensions(prefs, &mut features[id], "size");
        }
    }
    let projected = json!({"main":main,"features":features});
    // Layout nodes reject unknown fields and accept only built-in feature IDs and axes.
    crate::features::validate_backup(&projected)?;
    Ok(projected)
}

pub(super) fn project(file: &str, v: &Value) -> Result<Value> {
    Ok(match file {
        "config.json" => {
            let mut out = fields(
                v,
                "",
                &[
                    ("provider", "api codex"),
                    ("hostRestartPolicy", "force ask"),
                ],
            );
            // An explicit local Codex choice supersedes the inert legacy provider.
            // Fixed IDs stay in local backups, since custom IDs can reveal account details.
            if v["codexModel"].is_string() {
                out.as_object_mut().unwrap().remove("provider");
            } else if match v["provider"].as_str() {
                Some(provider) => provider != "codex",
                None => v["baseUrl"].as_str().is_some_and(|url| !url.is_empty()),
            } {
                out["provider"] = "api".into();
            }
            out["performance"] = fields(&v["performance"], "monitoringEnabled", &[]);
            out["stepwise"] = fields(
                &v["stepwise"],
                "enabled quickPromptsEnabled quickPromptLabelOnly answerOutlineEnabled promptEnhancementEnabled sideChatHandoffEnabled sideChatIndependentEnabled tokenMeterEnabled chatArchiveEnabled gitHistoryEnabled taskProgressEnabled grokbotEnabled grokbotAutoSync maxItems maxInputChars maxOutputTokens timeoutMs",
                &[
                    ("generationMode", "auto manual"),
                    ("directionSource", "auto manual smart"),
                    (
                        "protocol",
                        "auto responses chat_completions anthropic_messages",
                    ),
                    ("quickPromptClickMode", "fill direct hybrid"),
                ],
            );
            out
        }
        "panel.json" => {
            let mut out = fields(
                v,
                "alwaysOnTop settingsAdvanced",
                &[
                    ("language", "system en zh-CN"),
                    ("settingsTheme", "codex auto light dark"),
                    ("settingsStyle", "chatgpt palboo"),
                ],
            );
            out["startup"] = fields(
                &v["startup"],
                "",
                &[
                    ("mode", "restore closed open"),
                    ("location", "inside outside"),
                ],
            );
            out["lifecyclePreview"] = fields(
                &v["lifecyclePreview"],
                "",
                &[
                    ("display", "popup menu hidden"),
                    ("material", "auto glass frosted matte"),
                    ("progress", "line segments pixels energy"),
                ],
            );
            out["ui"] = fields(
                &v["ui"],
                "width height dockWidth splitRatio fontOffset labelOnly sidebarNewChat sidebarDots",
                &[
                    ("layoutMode", "capsule workbench"),
                    ("feature", "workbench outline board"),
                    ("material", "matte frosted native-glass"),
                    ("liquidVariant", "regular clear"),
                    ("promptClickMode", "fill direct hybrid"),
                ],
            );
            let typography = |v| {
                fields(
                    v,
                    "scale customSize",
                    &[
                        ("mode", "follow custom"),
                        ("source", "body session composer"),
                    ],
                )
            };
            out["typography"] = typography(&v["typography"]);
            for surface in ["settings", "sidebar", "desktop", "edge", "overlay"] {
                if let Some(font) = v["surfaceTypography"].get(surface) {
                    out["surfaceTypography"][surface] = typography(font);
                }
            }
            out
        }
        "features.json" => layout(v)?,
        "surfaces.json" => {
            // capture() serializes through the typed schema and moves screen into machine.
            // Validate again to bound all map keys and strings before publishing.
            crate::surfaces::validate_backup(v)?;
            let edge = fields(
                &v["edge"],
                "position keepOpen",
                &[("edge", "left right top")],
            );
            let mut themes = json!({});
            for place in crate::surfaces::PLACEMENTS {
                themes[place] = fields(
                    &v["themes"][place],
                    "",
                    &[
                        ("theme", "black matte frosted native-glass"),
                        ("liquidVariant", "regular clear"),
                    ],
                );
            }
            json!({"themes":themes, "edge":edge, "edgeTabs":{
                "order":v["edgeTabs"]["order"], "selected":v["edgeTabs"]["selected"]
            }})
        }
        "tasks.json" => {
            let mut out = fields(
                v,
                "boardEnabled",
                &[
                    ("displayMode", "board list"),
                    ("viewMode", "merged expanded"),
                ],
            );
            dimensions(v, &mut out, "windowSize");
            out
        }
        "model-control.json" => fields(v, "enabled showUsage modelColumnWidth showPersistent", &[]),
        "web-library.json" => fields(v, "enabled", &[]),
        "reader-preferences.json" => fields(v, "sidebarWidth infoWidth sidebarPinned", &[]),
        "terminology-settings.json" => fields(
            v,
            "enabled semantic autoExpand jumpOnClick cardWidth",
            &[
                ("cardStyle", "plain frost"),
                ("cardMaterial", "matte frosted native-glass black custom"),
                ("cardLiquidVariant", "regular clear"),
            ],
        ),
        _ => anyhow::bail!("Unsupported automatic backup file"),
    })
}

pub fn settings(mut archive: Archive) -> Result<Archive> {
    archive
        .sections
        .retain(|id, _| super::archive::portable_section(id));
    for section in archive.sections.values_mut() {
        for (file, value) in &mut section.files {
            *value = project(file, value)?;
        }
    }
    archive.version = 2;
    archive.check()?;
    Ok(archive)
}

// A missing field in a settings overlay always belongs to the target installation.
pub fn apply(file: &str, target: &mut Value, patch: &Value) {
    // A layout's visible tabs refer to its own group membership. Carry the complete
    // validated layout together; merging optional keys from a different layout breaks it.
    if file == "features.json"
        && let Some(layouts) = patch["main"]["layouts"].as_object()
    {
        for place in layouts.keys() {
            if let Some(current) = target.pointer_mut(&format!("/main/layouts/{place}")) {
                *current = Value::Null;
            }
        }
    }
    overlay(target, patch);
}
fn overlay(target: &mut Value, patch: &Value) {
    if let Some(object) = patch.as_object() {
        if !target.is_object() {
            *target = json!({});
        }
        for (key, value) in object {
            overlay(&mut target[key], value);
        }
    } else {
        *target = patch.clone();
    }
}
