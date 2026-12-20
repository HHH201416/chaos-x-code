use std::path::PathBuf;

fn main() {
    // The GNU toolchain links rusqlite against the system SQLite DLL
    // (`winsqlite3.dll`, shipped with Windows 10 1709+) instead of compiling
    // SQLite C sources. GNU ld/lld resolves `-lsqlite3` by searching for a file
    // named `libsqlite3.dll`, so we expose a build-time copy of the system DLL
    // under that name inside `vendor/sqlite` (git-ignored, never shipped).
    #[cfg(windows)]
    prepare_winsqlite_alias();
    tauri_build::build()
}

#[cfg(windows)]
fn prepare_winsqlite_alias() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default());
    let dir = manifest.join("vendor").join("sqlite");
    let _ = std::fs::create_dir_all(&dir);
    let target = dir.join("libsqlite3.dll");
    if target.is_file() {
        return;
    }
    let candidates = [
        PathBuf::from(r"C:\Windows\System32\winsqlite3.dll"),
        PathBuf::from(r"C:\Windows\Sysnative\winsqlite3.dll"),
    ];
    for src in candidates {
        if src.is_file() {
            if std::fs::copy(&src, &target).is_ok() {
                println!("cargo:warning=Chaos X Code: linked system SQLite from {}", src.display());
                break;
            }
        }
    }
}
