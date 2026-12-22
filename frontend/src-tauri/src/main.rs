#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    csu_companion_lib::run()
}
