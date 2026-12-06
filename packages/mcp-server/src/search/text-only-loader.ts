// Registered only inside the text-embedding worker. Never loads sharp's native binary.
const stub =
  "data:text/javascript," +
  encodeURIComponent(
    `export default function sharp(){throw new Error('Image processing is unavailable in the text-only embedding worker.');}`
  );
export async function resolve(
  specifier: string,
  context: { parentURL?: string },
  nextResolve: (specifier: string, context: any) => Promise<any>
) {
  if (
    specifier === "sharp" &&
    context.parentURL?.includes("/@xenova/transformers/")
  )
    return { url: stub, shortCircuit: true };
  return nextResolve(specifier, context);
}
