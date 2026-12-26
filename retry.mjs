/** NVIDIA's evidence can be dated a few seconds ahead of this computer's clock. It fails before anything is sent. */
const isTooNew = (error) => /not_yet_valid/.test(error?.message ?? '');

export async function retryTooNew(action, waitsMs = [3_000, 10_000]) {
  for (const wait of waitsMs) {
    try {
      return await action();
    } catch (error) {
      if (!isTooNew(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return action();
}
