#[cfg(target_os = "linux")]
mod contract;
#[cfg(target_os = "linux")]
mod runtime;
#[cfg(target_os = "linux")]
mod supervisor;

#[cfg(target_os = "linux")]
#[tokio::main]
async fn main() {
    runtime::serve().await
}

#[cfg(not(target_os = "linux"))]
fn main() {
    eprintln!(r#"{{"level":"error","event":"prover_requires_linux"}}"#);
    std::process::exit(1)
}
