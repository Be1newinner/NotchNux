// Light or dark, for the colours set from JavaScript. The stylesheet's light
// version is src/light.css, made by dev/make-light.py.

let light = false;

export function setLight(on) {
    light = on;
}
export function isLight() {
    return light;
}

// The island's solid fill, and what is written on it.
export function islandRgb() {
    return light ? [250, 250, 252] : [0, 0, 0];
}
export function inkHex() {
    return light ? '#1d1d1f' : '#ffffff';
}
// The same for Cairo, channels in 0..1.
export function inkRgba(alpha) {
    return light ? [0, 0, 0, alpha] : [1, 1, 1, alpha];
}

// A colour picked for the dark island, darkened on the light one until it has
// 3.2:1 contrast with white. Black text on it stays readable too.
export function toneRgb(rgb) {
    if (!light)
        return rgb;
    let lum = k => {
        let [r, g, b] = rgb.map(c => c * k).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    let k = 1;
    while (1.05 / (lum(k) + 0.05) < 3.2)
        k -= 0.02;
    return rgb.map(c => c * k);
}
export function tone(hex) {
    if (!light || !hex)
        return hex;
    let rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    return '#' + toneRgb(rgb).map(c => Math.round(c * 255).toString(16).padStart(2, '0')).join('');
}
