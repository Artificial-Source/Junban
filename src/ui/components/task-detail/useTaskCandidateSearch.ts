import { useEffect, useState } from "react";
import { listTasks, type TaskDto } from "../../api/client";

export function useTaskCandidateSearch(
  open: boolean,
  selectCandidates: (tasks: TaskDto[]) => TaskDto[],
) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<TaskDto[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const search = query.trim();
    if (!open || !search) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const handle = window.setTimeout(() => {
      setSearching(true);
      void listTasks({ search, limit: 8 })
        .then((page) => {
          if (!cancelled) setResults(selectCandidates(page.tasks));
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [open, query, selectCandidates]);

  function clear() {
    setQuery("");
    setResults([]);
  }

  return { query, setQuery, results, searching, clear };
}
