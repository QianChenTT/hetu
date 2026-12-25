// How fast a CI runner is, read from the pack's first stage, and the mark past which tier 0 doesn't run on it. The stage
// runs from the start of scripts/tier0.ts to electron-builder's build: hetu's bundles built and the builder loaded, the
// same work every run, so it times the machine's processor and disk before any instance starts

// Its usual seconds on a GitHub runner: the medians of 355 Windows and 38 macOS runs of December 2026, whose slowest
// healthy ones took 2.3 and 3.3
const USUAL: Partial<Record<string, number>> = { win32: 1.6, darwin: 2.1 }
// The one runner seen too slow for tier 0's waits took 5 times the usual
const TIMES = 3

// Why tier 0 won't run on this machine, or null when it will. Only a GitHub runner is judged, the one kind of machine
// whose usual is known
export function slowRunnerReason(seconds: number, platform: string, env: NodeJS.ProcessEnv): string | null {
  const usual = USUAL[platform]
  if (env.GITHUB_ACTIONS !== 'true' || usual === undefined || seconds <= usual * TIMES) return null
  return `tier 0 did not run: this runner looks too slow to judge hetu. Building hetu up to electron-builder took ${seconds.toFixed(1)} s, usually ${usual} s on this system, and the mark is ${(usual * TIMES).toFixed(1)} s. Nothing was tested, so run the job again. If it repeats, look for what made hetu's own build slower`
}
