// Interference colours of a thin film, computed over the visible spectrum.
// R(wavelength) = sin^2(pi * path / wavelength): the two reflections cancel
// when the optical path is a whole number of wavelengths.  Beetle shells stack
// many such layers, which narrows the band; squaring stands in for that.

// CIE 1931 colour matching functions, the fit by Wyman, Sloan and Shirley (2013).
const g = (x, m, a, b) => Math.exp(-0.5 * ((x - m) * (x < m ? a : b)) ** 2);
const X = (l) => 0.362 * g(l, 442, 0.0624, 0.0374) + 1.056 * g(l, 599.8, 0.0264, 0.0323) - 0.065 * g(l, 501.1, 0.049, 0.0382);
const Y = (l) => 0.821 * g(l, 568.8, 0.0213, 0.0247) + 0.286 * g(l, 530.9, 0.0613, 0.0322);
const Z = (l) => 1.217 * g(l, 437, 0.0845, 0.0278) + 0.681 * g(l, 459, 0.0385, 0.0725);

export function filmColours(n, maxPath) {
  const out = new Uint8Array(n * 3);
  let white = [0, 0, 0];
  for (let l = 390; l <= 730; l += 4) white = [white[0] + X(l), white[1] + Y(l), white[2] + Z(l)];
  for (let i = 0; i < n; i++) {
    const path = (i / (n - 1)) * maxPath;
    let x = 0, y = 0, z = 0;
    for (let l = 390; l <= 730; l += 4) {
      const r = Math.sin((Math.PI * path) / l) ** 4;
      x += r * X(l); y += r * Y(l); z += r * Z(l);
    }
    x *= 0.9505 / white[0]; y *= 1 / white[1]; z *= 1.089 / white[2];
    let c = [3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.204 * y + 1.057 * z];
    const lo = Math.min(...c);                                  // out of gamut: add white
    if (lo < 0) c = c.map((v) => y + ((v - y) * y) / (y - lo));
    c.forEach((v, k) => { out[i * 3 + k] = Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))); });
  }
  return out;
}
