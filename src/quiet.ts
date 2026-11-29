/**
 * Node prints an ExperimentalWarning when node:sqlite loads (and, in development, for type stripping).
 * Both are built into Node and are what keep this tool free of native dependencies, so drop those
 * two warnings and pass every other warning through. Must run before node:sqlite is imported.
 */
const QUIET = ["SQLite is an experimental feature", "Type Stripping is an experimental feature"];
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: any[]) => {
  const msg = typeof warning === "string" ? warning : warning.message;
  if (QUIET.some((q) => msg.includes(q))) return;
  return (emit as any)(warning, ...rest);
}) as typeof process.emitWarning;
