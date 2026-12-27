// The size and side each view of hetu-plugins asks for in a grid state, which its manifest doesn't say yet: invented, and
// answered by the fake core as the manifest would say it. By owner/view
export const SHAPES: Readonly<Record<string, Record<string, unknown>>> = {
  'file-explorer/files': { size: { width: { min: 160, preferred: 260, max: 400 } }, side: 'left' },
  'search/search': { size: { width: { min: 160, preferred: 280, max: 420 } }, side: 'left' },
  'links/links': { size: { width: { min: 200, preferred: 280, max: 400 } }, side: 'right' },
  'footnotes/footnotes': { size: { height: { min: 120, preferred: 200 } }, side: 'under' },
  'images/images': { size: { width: { min: 160 }, height: { min: 120 } }, side: 'under' },
  'note-history/history': { size: { width: { min: 200, preferred: 300 } }, side: 'right' },
  // The settings stand in the status row today, which the grid has none of
  'hidden-marks/settings': { kind: 'view', size: { width: { min: 160, preferred: 220, max: 320 } }, side: 'left' },
  'hidden-marks/elements': { size: { width: { min: 160, preferred: 220, max: 320 } }, side: 'left' },
  // No plugin has it: a state that needs an eighth view adds it
  'links/unlinked': { size: { width: { min: 160, preferred: 240, max: 400 } }, side: 'right' },
}
