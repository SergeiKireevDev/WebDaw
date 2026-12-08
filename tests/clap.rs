//! CLAP hosting with plugins loaded directly into this process, tested against real plugin
//! binaries built from testplugins/clap-test.

mod common;

/// One test function: the plugin scan happens once per process and reads CLAP_PATH.
#[test]
fn hosts_clap_plugins_in_process() {
    common::host_checks();
    assert!(!daw::clap_host::sandboxed());
}
