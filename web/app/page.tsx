import { ForkLabel } from "./ForkLabel";

export default function StartPage() {
  return (
    <main>
      <h1>Tutela</h1>
      <ForkLabel />
      <form action="/loan" method="get">
        <label htmlFor="address">Loan address</label>{" "}
        <input id="address" name="address" required pattern="0x[0-9a-fA-F]{40}" size={44} />{" "}
        <button type="submit">Check loan</button>
      </form>
      <p>
        <a href="/health">Check the health of any loan</a>
      </p>
    </main>
  );
}
