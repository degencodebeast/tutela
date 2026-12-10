// Shown while the page server reads the chain. On a fork a cold read can take up to 30 s, and without this the browser
// shows nothing until the page is ready. It has no timer: it stays until the page replaces it. The loan and borrow pages
// put it in a Suspense boundary after they check the address, so a bad address still answers 404.
export function ReadingChain() {
  return (
    <section className="t-panel t-msg" role="status">
      <p>Loading loan data. This can take a few seconds.</p>
    </section>
  );
}
