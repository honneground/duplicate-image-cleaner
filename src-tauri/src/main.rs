#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if duplicate_image_cleaner_lib::maybe_handle_uninstall_flag() {
        return;
    }
    duplicate_image_cleaner_lib::run();
}
