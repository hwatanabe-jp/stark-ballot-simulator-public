#![no_main]
#![no_std]

use contract_core::AggregatorInput;
use guest::tally::verify_and_tally_checked_output;
use risc0_zkvm::guest::env;

#[cfg(not(test))]
risc0_zkvm::guest::entry!(guest_main);

/// Selecting every target for a native test run builds this binary as a test
/// executable. It has no tests and must not enter the zkVM entry point.
#[cfg(test)]
#[no_mangle]
pub extern "C" fn main() -> i32 {
    0
}

pub fn guest_main() {
    let input: AggregatorInput = env::read();
    let output = verify_and_tally_checked_output(&input)
        .unwrap_or_else(|e| panic!("Input validation failed: {}", e));
    env::commit(&output);
}
