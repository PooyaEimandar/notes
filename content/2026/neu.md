---
title: Neu - Neural rendering engine
date: 2026-12-27
tags: [graphics, webgpu, webgl2, metal, wasm]
image: asset/neu/shots/webgpu-radiance-turbine.webp
image_alt: Two fans beneath the Turbine sign and yellow arrows painted on the wet arena floor.
summary: Neu is a neural rendering engine built around a shared C23 core. Frontline, its first game, shows how trained models can light the same arena on Metal, WebGPU, and WebGL2.
---

<link rel="stylesheet" href="asset/neu/compare.css">

After implementing [ReSTIR global illumination](https://pooya.ai/webgpu/restirgi/) as part of [my WebGPU examples](my-webgpu-examples.md), I started [Neu](https://github.com/PooyaEimandar/neu/) as a hobby project. I wanted to build a neural rendering engine that could use models trained offline to render scenes in real time on older GPUs. I was particularly interested in how far I could take that idea in a browser with only WebGL2.

## A shared C23 core

Everything was written around a single C23 core with [CBMC, bounded model checker](https://github.com/diffblue/cbmc). The macOS build compiles the core to native code and the browser build uses Emscripten to compile the same source to WebAssembly.

The core updates the game world 60 times a second. It handles movement, detects collisions, and determines what each shot hits. The simulation runs independently of the renderer. At a steady 30 frames per second, the game advances by two simulation steps per frame.

Metal and WebGPU share a render hardware interface (RHI). The renderer uses this interface to create buffers and textures, configure pipelines, and submit work to the GPU. The build selects the appropriate implementation and translates the main Metal shaders into WGSL for WebGPU. WebGL2 uses a separate renderer that reads the same game state.

## From training to a shader

Neu’s training scripts use Python and MLX on Apple silicon. The material shading network takes 16 inputs. Eight identify the material, and the other eight describe the lighting. Two hidden layers, each with 32 neurons, feed an output layer that produces an RGB color.

The training scripts export the weights and biases as 16-bit floating-point values. Each renderer can then choose when to evaluate the network. Metal and WebGPU can evaluate it as they trace rays through the scene. WebGL2 evaluates it when the level loads and stores the results in a texture for use during play.

## Frontline

Frontline is the first game built with Neu. It’s a 3v3 first-person shooter with five routes through an industrial arena. The game runs on macOS with Metal and in the browser with WebGPU or WebGL2.

<figure class="fl-play">
  <picture><source media="(prefers-reduced-motion: reduce)" srcset="asset/neu/shots/webgpu-radiance-start.webp"><img src="asset/neu/gameplay.gif" alt="First-person gameplay in Frontline, advancing into Bay 02 with Neural Radiance enabled." width="768" height="432" loading="lazy" decoding="async"></picture>
  <figcaption><span>Heading into Bay 02 in Frontline with Neural Radiance enabled.</span> <button type="button" hidden>Hide animation</button></figcaption>
</figure>

## Three ways to light the same room

The game can switch rendering modes in the middle of a round. Pressing **0**, **1**, or **2** changes the lighting while the robots continue to move.

**0 - No Neural.** This mode provides a baseline. Each material reflects a fixed fraction of the light that hits it. The rifle and the robots use lighting baked into their meshes.

**1 - Neural Shading.** On WebGPU and Metal, the material network calculates the color at each ray hit using the properties of the surface and the local lighting.

**2 - Neural Radiance.** An offline path tracer samples the lighting at about 16.3 million points on the arena’s surfaces. Neu stores a compact code for each point and records how much light comes from nearby groups of lamps. During play, a network decodes the lighting. When a player shoots out a strip light, both the wall it illuminated and the wall’s reflection on the floor grow darker.

## Compare the frames

Both lighting comparisons use Metal. In **No Neural vs Neural Radiance**, the yellow arrows on the wet floor of the Turbine Pit make it easy to see how the reflected light changes. In **Neural Shading vs Neural Radiance**, the **South Start** view shows how far the light above the **01** stencil reaches down the wall.

All three GPU API comparisons use Neural Radiance on both sides.

<figure class="fl-compare" aria-label="Frontline frame comparison">
  <div class="fl-controls" hidden>
    <label>Scene<select id="fl-scene">
      <option value="turbine">Turbine Pit - Fans</option>
      <option value="start">South Start - Bay 01</option>
      <option value="pillar">Turbine Pit - Concrete</option>
      <option value="rail">Turbine Pit - Barrier</option>
      <option value="steel">North Hall - Light housing</option>
      <option value="coolant">Workshop - Coolant pipes</option>
      <option value="header">Workshop - Sign and guards</option>
      <option value="end">Workshop - Cabinet end</option>
    </select></label>
    <label>Compare<select id="fl-pair">
      <option value="plain radiance">No Neural vs Neural Radiance (Metal)</option>
      <option value="shading radiance">Neural Shading vs Neural Radiance (Metal)</option>
      <option value="webgl2 webgpu">WebGL2 vs WebGPU</option>
      <option value="webgl2 metal">WebGL2 vs Metal</option>
      <option value="webgpu metal">WebGPU vs Metal</option>
    </select></label>
  </div>
  <div class="fl-frame">
    <img src="asset/neu/shots/metal-radiance-turbine.webp" alt="Turbine Pit fans with Neural Radiance on Metal" width="1920" height="1080" loading="lazy">
    <img src="asset/neu/shots/metal-plain-turbine.webp" alt="Turbine Pit fans with No Neural on Metal" width="1920" height="1080" loading="lazy">
    <span class="fl-divider" hidden></span>
    <input type="range" min="0" max="100" step="1" value="50" aria-label="Image divider" hidden>
  </div>
  <div class="fl-status" role="status"></div>
  <figcaption>Drag the divider or use the arrow keys.</figcaption>
</figure>

The WebGL2 and WebGPU frames were captured in Chrome. The Metal frames came from a separate match on macOS, so the positions of the rifle and the robots may vary slightly.

## How WebGL2 renders the arena

The WebGPU and Metal renderers use compute shaders to trace rays through the arena. WebGL2 rasterizes triangles built from the same geometry the game uses to detect collisions with walls and cover.

In **Neural Shading** mode, the WebGL2 lookup texture holds a 16 × 16 × 16 grid for each of the eight materials. The three axes represent fill light, diffuse light, and specular highlights. A fragment shader fills each grid with colors when the level loads. During play, the renderer interpolates between those colors as the lighting changes.

In **Neural Radiance** mode, WebGL2 reads the same surface codes as WebGPU. A fragment shader decodes them as it draws each wall. When a light goes out, the renderer updates the affected parts of the lighting grid.

## Next steps

I plan to replay the same Frontline match on several older GPUs and measure how often frames exceed the 33.3 ms budget for 30 FPS. I’m also adding production-ready multiplayer support to Frontline so I can gather more gameplay data from live matches.

## Try Frontline online
- **[Play stable version](https://pooya.ai/neu)**
- **[Play nightly version](https://pooya.ai/neu/nightly)**


<script src="asset/neu/compare.js" defer></script>
