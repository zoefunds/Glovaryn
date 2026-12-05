let pending: ReturnType<typeof load> | undefined;

async function load() {
  const [{ createClient }, { studioDevnet }, { TransactionHashVariant }] = await Promise.all([
    import('genlayer-js'), import('genlayer-js/chains'), import('genlayer-js/types'),
  ]);
  return { client: createClient({ chain: studioDevnet }), finalized: TransactionHashVariant.LATEST_FINAL };
}

export const studioClient = () => pending ??= load().catch(error => {
  pending = undefined;
  throw error;
});
