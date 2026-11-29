// Hands listener the data of each message the window posted to itself, as a preload passes main's words on to its page
// and the page answers, never one a frame or another window posted. Data is the shape the listener reads it as,
// unchecked. Called, the answer stops it
export function onOwnMessage<Data = Record<string, unknown>>(listener: (data: Data | null, event: MessageEvent) => void): () => void {
  const heard = (event: MessageEvent) => {
    if (event.source !== window || event.origin !== location.origin) return
    listener(event.data as Data | null, event)
  }
  window.addEventListener('message', heard)
  return () => window.removeEventListener('message', heard)
}
