/** Remove the static placeholder from index.html once the workspace, or an error the user must read, is on screen. */
export function dismissStartupPlaceholder(): void {
  document.getElementById("startup-placeholder")?.remove();
}
