//! What the scene tells the page. Outside the browser these do nothing.
//!
//! Events, dispatched on `window` with a number as their detail:
//!
//! - `notes:ready`   the renderer has started
//! - `notes:scene`   the scene file was loaded; the detail is the note count
//! - `notes:failed`  the scene file could not be read; nothing will be drawn
//! - `notes:select`  a note was selected; -1 when the selection was cleared
//! - `notes:hover`   the pointer is over a note; -1 when it is over none
//! - `notes:lost`    the browser took the GPU device away; the scene is gone

use sib::render::RenderContext;

#[cfg(target_arch = "wasm32")]
pub fn emit(name: &str, detail: f64) {
    let init = web_sys::CustomEventInit::new();
    init.set_detail(&wasm_bindgen::JsValue::from_f64(detail));
    if let Ok(event) = web_sys::CustomEvent::new_with_event_init_dict(name, &init)
        && let Some(window) = web_sys::window()
    {
        let _ = window.dispatch_event(&event);
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub fn emit(_name: &str, _detail: f64) {}

#[cfg(target_arch = "wasm32")]
pub fn report(message: &str) {
    web_sys::console::error_1(&wasm_bindgen::JsValue::from_str(message));
}

#[cfg(not(target_arch = "wasm32"))]
pub fn report(message: &str) {
    eprintln!("{message}");
}

/// Moves the canvas that winit created into the page's scene element.
#[cfg(target_arch = "wasm32")]
pub fn mount_canvas(context: &RenderContext) {
    use sib::render::winit::platform::web::WindowExtWebSys;

    let Some(canvas) = context.window.canvas() else {
        return;
    };
    canvas.set_id("webgpu-canvas");
    let _ = canvas.set_attribute("aria-hidden", "true");
    let _ = canvas.set_attribute("tabindex", "-1");
    if let Some(mount) = web_sys::window()
        .and_then(|window| window.document())
        .and_then(|document| document.get_element_by_id("scene"))
    {
        let _ = mount.insert_before(&canvas, mount.first_child().as_ref());
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub fn mount_canvas(_context: &RenderContext) {}

/// Sib starts its web surface at the size of the browser viewport. Our canvas
/// lives in a resizable panel, so projection, pointer input and the surface
/// must all use the panel's physical dimensions instead.
#[cfg(target_arch = "wasm32")]
pub fn size_canvas(context: &mut RenderContext) {
    use sib::render::winit::platform::web::WindowExtWebSys;

    let Some(canvas) = context.window.canvas() else {
        return;
    };
    let scale = context.window.scale_factor().max(1.0);
    let width = (f64::from(canvas.client_width()) * scale).round() as u32;
    let height = (f64::from(canvas.client_height()) * scale).round() as u32;
    if width == 0 || height == 0 || (context.size.width == width && context.size.height == height) {
        return;
    }
    context.size.width = width;
    context.size.height = height;
    context.surface_config.width = width;
    context.surface_config.height = height;
    context
        .surface
        .configure(&context.device, &context.surface_config);
}

#[cfg(not(target_arch = "wasm32"))]
pub fn size_canvas(_context: &mut RenderContext) {}

#[cfg(target_arch = "wasm32")]
pub fn set_cursor(context: &RenderContext, cursor: &str) {
    use sib::render::winit::platform::web::WindowExtWebSys;

    if let Some(canvas) = context.window.canvas() {
        let _ = canvas.style().set_property("cursor", cursor);
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub fn set_cursor(_context: &RenderContext, _cursor: &str) {}
