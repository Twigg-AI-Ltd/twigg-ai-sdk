import { resumeUIMessageStream, stopChat } from '@twigg/ai-sdk';
import { twigg, visitorNamespace } from '@util/twigg';

// GET route to resume a turn still running after a reload: Twigg knows which run is live, so
// there is no stream store. The answer arrives whole once the turn has finished.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  // no content response when there is no active turn
  return resumeUIMessageStream(twigg, id, {
    namespace: await visitorNamespace(),
    messageMetadata: () => ({ createdAt: Date.now() }),
  });
}

// DELETE route to stop the stream: Twigg stops the turn, and the answer so far is kept.
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  console.log('canceling stream for chat', id);

  await stopChat(twigg, id, { namespace: await visitorNamespace() });

  return new Response(null, { status: 200 });
}
