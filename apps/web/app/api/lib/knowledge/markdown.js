function yamlScalar(value) {
  if (value === null || value === undefined) return null;
  const str = String(value);
  if (str === "") return '""';
  if (/[:#\n\[\]\{\},]|^\s|\s$/.test(str)) {
    return JSON.stringify(str);
  }
  return str;
}

function yamlArray(values) {
  if (!Array.isArray(values) || values.length === 0) return "[]";
  return `[${values.map((value) => yamlScalar(value)).join(", ")}]`;
}

function inferSourceName(source, fallback = null) {
  if (!source) return fallback;
  if (source.startsWith("file://")) return fallback;
  try {
    return new URL(source).hostname;
  } catch {
    return fallback;
  }
}

export function buildKnowledgeFrontmatter({
  id = null,
  type = "knowledge-item",
  source = null,
  sourcePath = null,
  sourceName = null,
  saved = null,
  tags = [],
  status = "unread",
  category = "knowledge",
  channel = null,
  sourceType = null,
  canonicalPath = null,
  rootLabel = null,
  confidence = null,
  supersedes = null,
} = {}) {
  const rows = [
    ["id", id],
    ["type", type],
    ["source", source],
    ["source_path", sourcePath],
    ["source_name", sourceName || inferSourceName(source)],
    ["saved", saved],
    ["tags", yamlArray(tags)],
    ["status", status],
    ["category", category],
    ["channel", channel],
    ["source_type", sourceType],
    ["canonical_path", canonicalPath],
    ["root_label", rootLabel || (canonicalPath ? canonicalPath.split("/")[0] : null)],
    ["confidence", confidence],
    ["supersedes", supersedes],
  ].filter(([, value]) => value !== null && value !== undefined);

  return [
    "---",
    ...rows.map(([key, value]) => `${key}: ${Array.isArray(value) ? yamlArray(value) : value}`),
    "---",
  ].join("\n");
}

export function buildKnowledgeMarkdown({
  id = null,
  type = "knowledge-item",
  title,
  summary = "",
  content = "",
  tags = [],
  source = null,
  sourcePath = null,
  sourceName = null,
  saved = null,
  status = "unread",
  category = "knowledge",
  channel = null,
  sourceType = null,
  canonicalPath = null,
  rootLabel = null,
  confidence = null,
  supersedes = null,
  bodyHeading = "## 原文内容",
} = {}) {
  const frontmatter = buildKnowledgeFrontmatter({
    id,
    type,
    source,
    sourcePath,
    sourceName,
    saved,
    tags,
    status,
    category,
    channel,
    sourceType,
    canonicalPath,
    rootLabel,
    confidence,
    supersedes,
  });

  return [
    frontmatter,
    `# ${title}`,
    summary ? `## AI 摘要\n${summary}` : null,
    content ? `${bodyHeading}\n${content}` : null,
  ].filter(Boolean).join("\n\n") + "\n";
}
