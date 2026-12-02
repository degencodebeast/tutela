/**
 * The "Join the waitlist" section. It is a plain link to the builder's Tally form: no script, frame or request to Tally
 * from this site. An empty `url` shows nothing, so no dead button appears. It sits below page content, never inside a result.
 */
export function Waitlist({ url }: { url: string }) {
  if (url === "") return null;
  return (
    <section className="t-waitlist" aria-labelledby="waitlist-heading">
      <h2 id="waitlist-heading">Join the waitlist</h2>
      <p>Tutela repays part of your stock loan on Base before a liquidator takes a bigger piece. Join to try it first.</p>
      <a className="t-link-btn" href={url} target="_blank" rel="noopener noreferrer">
        Join the waitlist
      </a>
      <small>The form opens on Tally, which stores your answers.</small>
    </section>
  );
}
