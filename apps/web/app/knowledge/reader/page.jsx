import { notFound } from "next/navigation";
import ReaderWorkspace from "../../../components/knowledge/reader/ReaderWorkspace";
export const dynamic = "force-dynamic";
export default function KnowledgeReaderPage() {
  if (process.env.KNOWLEDGE_READER_V2 !== "on") notFound();
  return <ReaderWorkspace />;
}
