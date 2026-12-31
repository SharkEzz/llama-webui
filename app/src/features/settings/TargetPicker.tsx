import { TAG_START } from '@llama-webui/shared';
import { ChevronsUpDown } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { call } from '@/lib/api';
import { formatDate } from '@/lib/format';

/** A version of llama.cpp: the latest commit (null), or a tag searched on the server (there are thousands). */
export function TargetPicker({
  label,
  tag,
  onSelect,
}: {
  label: string;
  tag: string | null;
  onSelect: (tag: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [tags, setTags] = useState<ReadonlyArray<{ tag: string | null; at: number }> | null>(null);
  const query = search.trim().toLowerCase();
  const valid = TAG_START.test(query);
  useEffect(() => {
    if (!open || !valid) return;
    const ac = new AbortController();
    call((api) => api.llamaBuild.tags({ query: query === '' ? {} : { q: query } }), { signal: ac.signal }).then(
      (found) => !ac.signal.aborted && setTags(found),
      () => !ac.signal.aborted && setTags([]),
    );
    return () => ac.abort();
  }, [open, query, valid]);

  const choose = (next: string | null) => {
    onSelect(next);
    setOpen(false);
  };
  const shown = valid ? (tags ?? []) : [];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant="secondary" size="sm" />}>
        <span className="text-muted-foreground">{label}</span> {tag ?? 'latest commit'} <ChevronsUpDown />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-0">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Search a tag, b13810…" value={search} onValueChange={setSearch} />
          <CommandList className="max-h-72 p-1">
            {query === '' && (
              <CommandItem value="latest" onSelect={() => choose(null)}>
                Latest commit
              </CommandItem>
            )}
            {shown.map((found) => (
              <CommandItem key={found.tag} value={found.tag ?? ''} onSelect={() => choose(found.tag)}>
                <span className="num">{found.tag}</span>
                <span className="ml-auto text-xs text-muted-foreground">{formatDate(found.at)}</span>
              </CommandItem>
            ))}
            <CommandEmpty>{tags === null && valid ? 'Loading…' : 'No such tag'}</CommandEmpty>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
