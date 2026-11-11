mod commands;
mod importers;
mod schema;
mod http;
mod environments;
mod ai;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .manage(http::HttpState::default())
    .manage(environments::EnvironmentState::default())
    .manage(ai::AiStorageState::default())
    .plugin(tauri_plugin_dialog::init())
    .plugin(
      tauri_plugin_log::Builder::default()
        .level(log::LevelFilter::Info)
        .build(),
    )
    .invoke_handler(tauri::generate_handler![
      commands::load_collection,
      commands::save_collection,
      commands::export_collection,
      commands::import_bruno_collection,
      commands::load_environment,
      environments::list_environments,
      environments::load_saved_environment,
      environments::save_environment,
      environments::delete_environment,
      environments::export_environment,
      environments::resolve_environment,
      environments::preview_environment,
      environments::resolve_environment_document,
      ai::load_ai_settings,
      ai::save_ai_settings,
      ai::ollama_models,
      ai::explain_ai_run,
      ai::chat_ai,
      http::send_request,
      http::cancel_request
    ])
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
