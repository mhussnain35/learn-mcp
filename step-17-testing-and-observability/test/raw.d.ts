// Vite's ?raw import gives a file's text, so the Worker-runtime tests can
// read the sample policies without node:fs.
declare module "*?raw" {
  const content: string;
  export default content;
}
