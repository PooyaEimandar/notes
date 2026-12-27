(() => {
  const play = document.querySelector('.fl-play');
  const toggle = play.querySelector('button');
  const poster = play.querySelector('source');
  const showAnimation = enabled => {
    poster.media = enabled ? 'not all' : 'all';
    toggle.textContent = enabled ? 'Hide animation' : 'Play gameplay GIF';
  };
  toggle.hidden = false;
  showAnimation(!matchMedia(poster.media).matches);
  toggle.addEventListener('click', () => showAnimation(poster.media === 'all'));

  const shots = new URL('shots/', document.currentScript.src);
  const viewer = document.querySelector('.fl-compare');
  const scene = viewer.querySelector('#fl-scene');
  const pair = viewer.querySelector('#fl-pair');
  const slider = viewer.querySelector('input');
  const status = viewer.querySelector('.fl-status');
  const frame = viewer.querySelector('.fl-frame');
  const modes = { plain: 'No Neural', shading: 'Neural Shading', radiance: 'Neural Radiance' };
  const apis = { webgl2: 'WebGL2', webgpu: 'WebGPU', metal: 'Metal' };

  let [leftLabel, rightLabel] = [modes.plain, modes.radiance];

  function move() {
    viewer.style.setProperty('--split', slider.value + '%');
    slider.setAttribute('aria-valuetext', slider.value + '% ' + leftLabel +
      ', ' + (100 - slider.value) + '% ' + rightLabel);
  }

  // Only replace the pair when both frames are ready for the current selection.
  let selection = 0;
  async function update() {
    const current = ++selection;
    const sides = pair.value.split(' ');
    const compareModes = Object.hasOwn(modes, sides[0]);
    const names = compareModes ? modes : apis;
    status.textContent = 'Loading frames…';
    const images = sides.map(side => {
      const [backend, shading] = compareModes ? ['metal', side] : [side, 'radiance'];
      const img = new Image(1920, 1080);
      img.src = new URL([backend, shading, scene.value].join('-') + '.webp', shots).href;
      img.alt = scene.selectedOptions[0].text + ', ' + modes[shading] + ' on ' + apis[backend];
      return img;
    });
    try {
      await Promise.all(images.map(image => image.decode()));
    } catch {
      if (current === selection) status.textContent = 'Couldn’t load this pair. The previous frames are still visible.';
      return;
    }
    if (current !== selection) return;
    const [right, left] = frame.querySelectorAll('img');
    left.replaceWith(images[0]);
    right.replaceWith(images[1]);
    [leftLabel, rightLabel] = sides.map(side => names[side]);
    status.textContent = '';
    move();
  }

  slider.addEventListener('input', move);
  viewer.querySelector('.fl-controls').addEventListener('change', update);
  viewer.querySelector('.fl-controls').hidden = false;
  viewer.querySelector('.fl-divider').hidden = false;
  slider.hidden = false;
  move();
  if (scene.selectedIndex !== 0 || pair.selectedIndex !== 0) update();
})();
