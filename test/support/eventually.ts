/** Retries an assertion until it passes, for effects that finish just after the response is sent. */
export async function eventually(check: () => Promise<void>, timeoutMs = 5000, intervalMs = 150): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
}
