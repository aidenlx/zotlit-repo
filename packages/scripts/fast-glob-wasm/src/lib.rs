const SCRATCH_SIZE: usize = 1 << 16;
static mut SCRATCH: [u8; SCRATCH_SIZE] = [0; SCRATCH_SIZE];

#[no_mangle]
pub extern "C" fn scratch() -> *mut u8 {
    &raw mut SCRATCH as *mut u8
}

#[no_mangle]
pub extern "C" fn scratch_size() -> usize {
    SCRATCH_SIZE
}

#[no_mangle]
pub extern "C" fn glob_match(glob_len: usize, path_len: usize) -> u32 {
    let bytes = unsafe { &*(&raw const SCRATCH) };
    let (Ok(glob), Ok(path)) = (
        std::str::from_utf8(&bytes[..glob_len]),
        std::str::from_utf8(&bytes[glob_len..glob_len + path_len]),
    ) else {
        return 0;
    };
    fast_glob::glob_match(glob, path) as u32
}

#[no_mangle]
pub extern "C" fn glob_validate(glob_len: usize) -> usize {
    let bytes = unsafe { &mut *(&raw mut SCRATCH) };
    let Err(error) = fast_glob::validate(&bytes[..glob_len]) else {
        return 0;
    };
    let message = error.to_string();
    let length = message.len().min(SCRATCH_SIZE);
    bytes[..length].copy_from_slice(&message.as_bytes()[..length]);
    length
}
