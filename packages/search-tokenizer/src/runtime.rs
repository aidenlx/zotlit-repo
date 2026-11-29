use core::alloc::{GlobalAlloc, Layout};
use core::ffi::c_void;
use core::panic::PanicInfo;

unsafe extern "C" {
    fn malloc(size: usize) -> *mut c_void;
    fn realloc(ptr: *mut c_void, size: usize) -> *mut c_void;
    fn free(ptr: *mut c_void);
    fn abort() -> !;
    #[cfg(not(windows))]
    fn posix_memalign(ptr: *mut *mut c_void, align: usize, size: usize) -> i32;
    #[cfg(windows)]
    fn _aligned_malloc(size: usize, align: usize) -> *mut c_void;
    #[cfg(windows)]
    fn _aligned_free(ptr: *mut c_void);
}

struct CHeap;

#[global_allocator]
static HEAP: CHeap = CHeap;

unsafe impl GlobalAlloc for CHeap {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if layout.align() <= align_of::<usize>() {
            return unsafe { malloc(layout.size()).cast() };
        }
        #[cfg(windows)]
        {
            unsafe { _aligned_malloc(layout.size(), layout.align()).cast() }
        }
        #[cfg(not(windows))]
        {
            let mut ptr = core::ptr::null_mut();
            if unsafe { posix_memalign(&mut ptr, layout.align(), layout.size()) } == 0 {
                ptr.cast()
            } else {
                core::ptr::null_mut()
            }
        }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, _layout: Layout) {
        #[cfg(windows)]
        if _layout.align() > align_of::<usize>() {
            unsafe { _aligned_free(ptr.cast()) };
            return;
        }
        unsafe { free(ptr.cast()) };
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        if layout.align() <= align_of::<usize>() {
            return unsafe { realloc(ptr.cast(), size).cast() };
        }
        let new_layout = unsafe { Layout::from_size_align_unchecked(size, layout.align()) };
        let new = unsafe { self.alloc(new_layout) };
        if !new.is_null() {
            unsafe {
                ptr.copy_to_nonoverlapping(new, size.min(layout.size()));
                self.dealloc(ptr, layout)
            };
        }
        new
    }
}

#[panic_handler]
fn panic(_: &PanicInfo) -> ! {
    unsafe { abort() }
}

#[unsafe(no_mangle)]
extern "C" fn rust_eh_personality() -> ! {
    unsafe { abort() }
}
