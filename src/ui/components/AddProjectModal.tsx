import type { ProjectDto } from "../api/client";
import { ProjectEditor } from "./ProjectEditor";

export function AddProjectModal({
  open,
  project,
  onClose,
}: {
  open: boolean;
  project?: ProjectDto;
  onClose: () => void;
}) {
  return open ? (
    <ProjectEditor key={project?.id ?? "new"} project={project} onClose={onClose} />
  ) : null;
}
