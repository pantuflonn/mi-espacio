import { ReaderView } from "@/client/reader/ReaderView";

/** A document from someone's Favoritos, in the reading view (never the editor). */
export default async function FavoriteReadPage({ params }: { params: Promise<{ id: string; docId: string }> }) {
  const { id, docId } = await params;
  return <ReaderView ownerId={id} docId={docId} />;
}
