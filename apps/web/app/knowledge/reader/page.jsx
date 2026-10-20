import { notFound } from "next/navigation";
import ReaderWorkspace from "../../../components/knowledge/reader/ReaderWorkspace";
import { knowledgeReaderEnabled } from "../../api/lib/knowledge/reader-rollout.js";
export const dynamic = "force-dynamic";
export default async function KnowledgeReaderPage() {
  if (!(await knowledgeReaderEnabled())) notFound();
  return <ReaderWorkspace />;
}
