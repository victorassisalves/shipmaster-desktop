#[path = "src/front_hash.rs"]
mod front_hash;

fn main() {
    // The front is embedded in the binary at compile time. Watching `src/` makes a front-only
    // change rebuild the binary, and the hash lets scripts/check-bundle.cjs and a test check it.
    println!("cargo:rerun-if-changed=../src");
    let hash = front_hash::hash_dir(std::path::Path::new("../src")).expect("read ../src");
    println!("cargo:rustc-env=FRONT_HASH={hash}");
    // The app's own commands go through Tauri's access control like any plugin command.
    let manifest = tauri_build::AppManifest::new().commands(&[
        "app_info",
        "orq_read",
        "orq_answer",
        "orq_watch",
        "orq_item_check",
        "orq_item_new",
        "orq_item_new_probe",
        "log_front",
        "notices_config",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("tauri build step");
}
