/**
 * Colours shared by the canvases and the stylesheet (styles.css mirrors these).
 * The palette follows a digital oscilloscope: a dark screen, a yellow channel-1
 * trace, a white reference waveform, and one channel colour per component.
 */
export const COLORS = {
  screen: '#05080f',
  screenGlow: '#0d1727',
  grid: 'rgba(150, 172, 214, 0.17)',
  gridSoft: 'rgba(150, 172, 214, 0.06)',
  frame: 'rgba(150, 172, 214, 0.5)',
  text: '#e9edf5',
  textSoft: '#97a3b9',
  trace: '#ffd23f',
  sketch: '#f4f6fb',
  gap: 'rgba(255, 93, 115, 0.2)',
  parts: ['#3fd0ff', '#ff6bb5', '#5be49b', '#a88bff', '#ff9f5a', '#7df0e4', '#ff7a7a', '#c5e86c'],
};

export const FONT_MONO = '"B612 Mono", ui-monospace, Menlo, Consolas, monospace';
export const FONT_SANS = '"B612", system-ui, sans-serif';
