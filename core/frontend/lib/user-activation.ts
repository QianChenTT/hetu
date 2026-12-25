// Uses up the human's activation, which a click or a key gives a page and its frames for 5 s, in every frame of the
// window at once. A frame gets it back with the human's next input in it. The page hands itself a fullscreen it never
// asks for, since handing one on uses the activation up and shows nothing. A window main refuses to open leaves it be.
// With none left the browser throws and there is nothing to use up
// https://html.spec.whatwg.org/multipage/interaction.html#consume-user-activation
export function useUpActivation(): void {
  try {
    window.postMessage(null, { targetOrigin: location.origin, delegate: 'fullscreen' } as WindowPostMessageOptions)
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotAllowedError')) throw error
  }
}
