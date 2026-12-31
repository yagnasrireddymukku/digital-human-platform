// His voice, drawn as a row of bars: the low notes in the middle, the high ones at both ends.
const HALF = 14;
const still = matchMedia('(prefers-reduced-motion: reduce)');

/**
 * `state()` is what the call is doing; `levels(count)` how loud he is at that many pitches, or null
 * when that can't be measured. Gives a function that tells how loud he is altogether, 0 to 1.
 */
export function drawVoice(box, state, levels) {
  const bars = Array.from({ length: HALF * 2 }, () => box.appendChild(document.createElement('i')));
  const heights = new Array(HALF).fill(0);

  function target(i, time) {
    const phase = state();
    if (phase === 'speaking') {
      const level = levels(HALF)?.[i];
      return level === undefined ? (.5 + .35 * Math.sin(time / 120 + i * 1.7)) * (1 - i / HALF * .6) : Math.min(1, level * (1.05 + i * .05));
    }
    if (phase === 'thinking' || phase === 'connecting') return .2 + .2 * Math.sin(time / 170 - i * .7);
    return .05 + .04 * Math.sin(time / 800 - i * .5);
  }

  return () => {
    const time = performance.now();
    heights.forEach((height, i) => {
      heights[i] = still.matches ? .3 : height + (target(i, time) - height) * .3;
      const size = `scaleY(${(.09 + heights[i] * .91).toFixed(3)})`;
      bars[HALF - 1 - i].style.transform = size;
      bars[HALF + i].style.transform = size;
    });
    return state() === 'speaking' ? Math.min(1, heights.reduce((sum, height) => sum + height, 0) / HALF * 1.9) : 0;
  };
}
