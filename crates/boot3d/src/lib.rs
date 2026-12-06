//! The minimal Rust/WebAssembly 3D app. The HTML page only loads this
//! module; everything else happens here:
//!
//! 1. Build the page: a full-window canvas and a small panel of text and a
//!    button, made with the same DOM calls JavaScript would use
//!    (`create_element`, `set_text_content`, `append_child`), through web-sys.
//! 2. Draw in 3D with the browser's own WebGL2, called directly from Rust: a
//!    field of cubes drawn in one instanced draw call, animated on the GPU.
//! 3. Keep the page live from Rust: a click handler on the button, and a
//!    readout rewritten twice a second.
//!
//! No engine and no math library: the camera matrices are the few functions
//! at the bottom of this file.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{
    Document, Element, HtmlCanvasElement, PerformanceResourceTiming, WebGl2RenderingContext as Gl,
    WebGlProgram, WebGlShader,
};

const GRID: i32 = 96;

const VERTEX_SHADER: &str = r#"#version 300 es
in vec3 a_pos;
in vec3 a_normal;
uniform mat4 u_view_proj;
uniform float u_time;
uniform int u_grid;
out vec3 v_color;
out vec3 v_normal;

const vec3 PALETTE[6] = vec3[6](
  vec3(0.91, 0.77, 0.42), vec3(0.77, 0.08, 0.84), vec3(0.30, 0.79, 0.94),
  vec3(1.00, 0.48, 0.10), vec3(0.84, 1.00, 0.21), vec3(1.00, 0.23, 0.19));

void main() {
  // Each instance is one cube; its place in the grid comes from its index.
  vec2 cell = vec2(float(gl_InstanceID % u_grid), float(gl_InstanceID / u_grid)) - float(u_grid - 1) * 0.5;
  float d = length(cell);
  float h = 0.7 + 0.5 * sin(d * 0.35 - u_time * 2.2) + 0.3 * sin(cell.x * 0.21 + u_time * 1.3);
  vec3 p = vec3(a_pos.x * 0.85, (a_pos.y + 0.5) * h * 3.0, a_pos.z * 0.85);
  gl_Position = u_view_proj * vec4(p + vec3(cell.x, 0.0, cell.y), 1.0);
  v_color = PALETTE[int(mod(floor(d * 0.22 - u_time * 0.6), 6.0))];
  v_normal = a_normal;
}
"#;

const FRAGMENT_SHADER: &str = r#"#version 300 es
precision highp float;
in vec3 v_color;
in vec3 v_normal;
out vec4 out_color;
void main() {
  float light = max(dot(normalize(v_normal), normalize(vec3(0.4, 1.0, 0.3))), 0.0);
  out_color = vec4(v_color * (0.35 + 0.7 * light), 1.0);
}
"#;

/// Runs as soon as the module is loaded.
#[wasm_bindgen(start)]
pub fn start() -> Result<(), JsValue> {
    let window = web_sys::window().ok_or("no window")?;
    let document = window.document().ok_or("no document")?;
    let performance = window.performance().ok_or("no performance")?;
    let started_at = performance.now();
    let body = document.body().ok_or("no body")?;
    body.set_attribute("style", "margin:0;height:100vh;overflow:hidden;background:#1b1430;color:#f4e7cc;font:13px/1.5 ui-monospace,Menlo,monospace")?;

    // The page, built from Rust.
    let canvas: HtmlCanvasElement = document.create_element("canvas")?.dyn_into()?;
    canvas.set_attribute("style", "display:block;width:100vw;height:100vh")?;
    body.append_child(&canvas)?;
    let panel = element(&document, "div", "position:fixed;left:12px;top:12px;max-width:min(440px,calc(100vw - 24px));padding:12px 14px;border-radius:8px;background:rgba(18,12,28,.86)", "")?;
    let title = element(&document, "div", "color:#e8c46a;font-weight:700;margin-bottom:4px", "Rust is drawing this")?;
    let boot = element(&document, "div", "", "Starting…")?;
    let status = element(&document, "div", "color:#a99cc4", "")?;
    let button = element(&document, "button", "margin-top:8px;font:inherit;color:#1b1430;background:#e8c46a;border:0;border-radius:6px;padding:6px 12px;cursor:pointer", "Pause")?;
    let back = element(&document, "a", "display:block;margin-top:8px;color:#e8c46a", "← All experiments")?;
    back.set_attribute("href", "./")?;
    for child in [&title, &boot, &status, &button, &back] {
        panel.append_child(child)?;
    }
    body.append_child(&panel)?;

    // A click handler written in Rust: it changes Rust state and the page.
    let paused = Rc::new(Cell::new(false));
    {
        let paused = paused.clone();
        let label = button.clone();
        let on_click = Closure::<dyn FnMut()>::new(move || {
            paused.set(!paused.get());
            label.set_text_content(Some(if paused.get() { "Resume" } else { "Pause" }));
        });
        button.add_event_listener_with_callback("click", on_click.as_ref().unchecked_ref())?;
        on_click.forget(); // the button keeps it for the life of the page
    }

    let gl: Gl = match canvas.get_context("webgl2")? {
        Some(context) => context.dyn_into()?,
        None => {
            boot.set_text_content(Some("This browser has no WebGL2, so there is nothing to draw on."));
            return Ok(());
        }
    };
    let program = link(&gl, VERTEX_SHADER, FRAGMENT_SHADER)?;
    gl.use_program(Some(&program));

    // One cube, uploaded once; the GPU draws GRID × GRID copies of it.
    let cube = cube_vertices();
    let vao = gl.create_vertex_array().ok_or("no vertex array")?;
    gl.bind_vertex_array(Some(&vao));
    let buffer = gl.create_buffer().ok_or("no buffer")?;
    gl.bind_buffer(Gl::ARRAY_BUFFER, Some(&buffer));
    gl.buffer_data_with_array_buffer_view(Gl::ARRAY_BUFFER, &js_sys::Float32Array::from(&cube[..]), Gl::STATIC_DRAW);
    for (name, offset) in [("a_pos", 0), ("a_normal", 12)] {
        let location = gl.get_attrib_location(&program, name) as u32;
        gl.enable_vertex_attrib_array(location);
        gl.vertex_attrib_pointer_with_i32(location, 3, Gl::FLOAT, false, 24, offset);
    }
    let u_view_proj = gl.get_uniform_location(&program, "u_view_proj");
    let u_time = gl.get_uniform_location(&program, "u_time");
    gl.uniform1i(gl.get_uniform_location(&program, "u_grid").as_ref(), GRID);
    gl.enable(Gl::DEPTH_TEST);
    gl.clear_color(0.106, 0.078, 0.188, 1.0);

    // The frame loop: requestAnimationFrame calls back into Rust each frame.
    let frame: Rc<RefCell<Option<Closure<dyn FnMut(f64)>>>> = Rc::new(RefCell::new(None));
    let next = frame.clone();
    let (mut last, mut anim, mut frames, mut window_start, mut window_frames) = (performance.now(), 0.0f64, 0u64, performance.now(), 0u32);
    *next.borrow_mut() = Some(Closure::new(move |now: f64| {
        let dt = ((now - last) / 1000.0).min(0.1);
        last = now;
        if !paused.get() {
            anim += dt;
        }

        // Match the canvas to its size on screen.
        let ratio = web_sys::window().map(|w| w.device_pixel_ratio()).unwrap_or(1.0).min(2.0);
        let (w, h) = ((canvas.client_width() as f64 * ratio) as u32, (canvas.client_height() as f64 * ratio) as u32);
        if canvas.width() != w || canvas.height() != h {
            canvas.set_width(w);
            canvas.set_height(h);
        }
        gl.viewport(0, 0, w as i32, h as i32);

        // A camera circling the field.
        let a = anim * 0.12;
        let eye = [(a.sin() * 92.0) as f32, 52.0, (a.cos() * 92.0) as f32];
        let view_proj = mul(&perspective(0.9, w as f32 / h.max(1) as f32, 0.5, 400.0), &look_at(eye, [0.0, 0.0, 0.0], [0.0, 1.0, 0.0]));
        gl.uniform_matrix4fv_with_f32_array(u_view_proj.as_ref(), false, &view_proj);
        gl.uniform1f(u_time.as_ref(), anim as f32);
        gl.clear(Gl::COLOR_BUFFER_BIT | Gl::DEPTH_BUFFER_BIT);
        gl.draw_arrays_instanced(Gl::TRIANGLES, 0, 36, GRID * GRID);

        frames += 1;
        window_frames += 1;
        if frames == 1 {
            let (files, kb) = downloaded();
            boot.set_text_content(Some(&format!(
                "First frame {:.0} ms after the page started loading (Rust started at {:.0} ms). {files} files, {kb:.0} KB as sent by the server.",
                now, started_at
            )));
        }
        if now - window_start >= 500.0 {
            let fps = window_frames as f64 * 1000.0 / (now - window_start);
            status.set_text_content(Some(&format!("{} cubes, one draw call · {fps:.0} fps · frame {frames}", (GRID * GRID))));
            window_start = now;
            window_frames = 0;
        }

        if let (Some(w), Some(callback)) = (web_sys::window(), frame.borrow().as_ref()) {
            let _ = w.request_animation_frame(callback.as_ref().unchecked_ref());
        }
    }));
    window.request_animation_frame(next.borrow().as_ref().unwrap().as_ref().unchecked_ref())?;
    Ok(())
}

/// Creates an element with inline style and text.
fn element(document: &Document, tag: &str, style: &str, text: &str) -> Result<Element, JsValue> {
    let el = document.create_element(tag)?;
    if !style.is_empty() {
        el.set_attribute("style", style)?;
    }
    el.set_text_content(Some(text));
    Ok(el)
}

/// How many files the page has downloaded so far, and their size as sent.
fn downloaded() -> (u32, f64) {
    let Some(performance) = web_sys::window().and_then(|w| w.performance()) else { return (0, 0.0) };
    let mut files = 0;
    let mut bytes = 0.0;
    for kind in ["navigation", "resource"] {
        for entry in performance.get_entries_by_type(kind).iter() {
            if let Ok(timing) = entry.dyn_into::<PerformanceResourceTiming>() {
                files += 1;
                bytes += timing.encoded_body_size();
            }
        }
    }
    (files, bytes / 1024.0)
}

fn compile(gl: &Gl, kind: u32, source: &str) -> Result<WebGlShader, String> {
    let shader = gl.create_shader(kind).ok_or("no shader")?;
    gl.shader_source(&shader, source);
    gl.compile_shader(&shader);
    if gl.get_shader_parameter(&shader, Gl::COMPILE_STATUS).as_bool().unwrap_or(false) {
        Ok(shader)
    } else {
        Err(gl.get_shader_info_log(&shader).unwrap_or_default())
    }
}

fn link(gl: &Gl, vertex: &str, fragment: &str) -> Result<WebGlProgram, JsValue> {
    let program = gl.create_program().ok_or("no program")?;
    gl.attach_shader(&program, &compile(gl, Gl::VERTEX_SHADER, vertex)?);
    gl.attach_shader(&program, &compile(gl, Gl::FRAGMENT_SHADER, fragment)?);
    gl.link_program(&program);
    if gl.get_program_parameter(&program, Gl::LINK_STATUS).as_bool().unwrap_or(false) {
        Ok(program)
    } else {
        Err(gl.get_program_info_log(&program).unwrap_or_default().into())
    }
}

/// A unit cube as 36 vertices of (position, normal), two triangles a face.
fn cube_vertices() -> Vec<f32> {
    let mut out = Vec::with_capacity(36 * 6);
    for axis in 0..3 {
        for sign in [-1.0f32, 1.0] {
            let mut n = [0.0f32; 3];
            n[axis] = sign;
            let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
            // Corners in an order that keeps every face wound the same way.
            let corners = if sign > 0.0 { [(-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)] } else { [(-1.0, -1.0), (-1.0, 1.0), (1.0, 1.0), (1.0, -1.0)] };
            for i in [0, 1, 2, 0, 2, 3] {
                let mut p = [0.0f32; 3];
                p[axis] = 0.5 * sign;
                p[u] = 0.5 * corners[i].0;
                p[v] = 0.5 * corners[i].1;
                out.extend_from_slice(&p);
                out.extend_from_slice(&n);
            }
        }
    }
    out
}

// Column-major 4×4 matrices, the layout WebGL expects.

fn perspective(fov_y: f32, aspect: f32, near: f32, far: f32) -> [f32; 16] {
    let f = 1.0 / (fov_y / 2.0).tan();
    let nf = 1.0 / (near - far);
    [f / aspect, 0.0, 0.0, 0.0, 0.0, f, 0.0, 0.0, 0.0, 0.0, (far + near) * nf, -1.0, 0.0, 0.0, 2.0 * far * near * nf, 0.0]
}

fn look_at(eye: [f32; 3], target: [f32; 3], up: [f32; 3]) -> [f32; 16] {
    let z = normalize(sub(eye, target));
    let x = normalize(cross(up, z));
    let y = cross(z, x);
    [x[0], y[0], z[0], 0.0, x[1], y[1], z[1], 0.0, x[2], y[2], z[2], 0.0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1.0]
}

fn mul(a: &[f32; 16], b: &[f32; 16]) -> [f32; 16] {
    let mut out = [0.0; 16];
    for col in 0..4 {
        for row in 0..4 {
            out[col * 4 + row] = (0..4).map(|k| a[k * 4 + row] * b[col * 4 + k]).sum();
        }
    }
    out
}

fn sub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn normalize(a: [f32; 3]) -> [f32; 3] {
    let l = dot(a, a).sqrt();
    [a[0] / l, a[1] / l, a[2] / l]
}
