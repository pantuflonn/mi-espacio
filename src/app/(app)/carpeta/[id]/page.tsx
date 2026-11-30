import { FolderView } from "@/client/views/FolderView";

export default async function FolderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <FolderView id={id} />;
}
