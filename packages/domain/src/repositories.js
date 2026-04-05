function missingMethods(target, methods) {
  return methods.filter((method) => typeof target?.[method] !== "function");
}

export const REPOSITORY_CONTRACTS = {
  goal: ["list", "create", "update", "archive"],
  schedule: ["listByDate", "create", "update", "remove"],
  knowledge: ["getByUrl", "create", "update", "enqueue"],
  inbox: ["push", "pullAll"],
  agent: ["list", "getFiles", "saveFile", "listHistory"],
};

export function assertRepositoryContract(name, target) {
  const methods = REPOSITORY_CONTRACTS[name];
  if (!methods) {
    throw new Error(`Unknown repository contract: ${name}`);
  }

  const missing = missingMethods(target, methods);
  if (missing.length > 0) {
    throw new Error(`${name} repository is missing methods: ${missing.join(", ")}`);
  }

  return target;
}
