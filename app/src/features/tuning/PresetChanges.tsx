import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/Select';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { type EmitLine, emitText } from '@/lib/presetEmits';
import { useTuning } from '@/lib/tuning';
import { cn } from '@/lib/utils';

/** What runs under a line's name, as the table shows it. */
const runs = (l: EmitLine): string | null => {
  if (l.status === 'left-out' || l.status === 'replaced') return l.yours;
  return emitText(l);
};

const KEEP = 'keep';
const USE = 'use';
const SELECT_ITEMS = [
  { value: KEEP, label: 'Keep yours' },
  { value: USE, label: "Use the preset's" },
];

/**
 * The flags and variables a preset adds to the page's, each with its control: an added one is applied or left out, a
 * replaced one keeps the page's value or takes the preset's. A choice applies at once.
 */
export function PresetChanges({
  open,
  onOpenChange,
  presetName,
  lines,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  presetName: string;
  lines: ReadonlyArray<EmitLine>;
}) {
  const choices = useTuning((s) => s.emitChoices);
  const chosen = Object.keys(choices.flags).length + Object.keys(choices.env).length > 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Changes from “{presetName}”</DialogTitle>
          <DialogDescription>
            What the preset adds to the command line and the variables of the sweep and the created profile. Your flags
            and variables win unless you take the preset&rsquo;s.
          </DialogDescription>
        </DialogHeader>
        {lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">The preset sets no flag and no variable.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Preset</TableHead>
                <TableHead>Yours</TableHead>
                <TableHead>Runs</TableHead>
                <TableHead className="text-right">Choice</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((l) => {
                const ran = runs(l);
                return (
                  <TableRow key={`${l.kind} ${l.name}`}>
                    <TableCell className="font-mono text-xs">{l.name}</TableCell>
                    <TableCell
                      className={cn(
                        'font-mono text-xs',
                        (l.status === 'left-out' || l.status === 'replaced') && 'text-muted-foreground line-through',
                      )}
                    >
                      {l.value ?? '(switch)'}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">{l.yours ?? '—'}</TableCell>
                    <TableCell className="font-mono text-xs">{ran ?? '—'}</TableCell>
                    <TableCell className="text-right">
                      {l.yours === null ? (
                        // pr-1: the switch's hit area (12px each side) stays within the cell, no horizontal scroll
                        <span className="inline-flex items-center gap-2 pr-1 text-xs">
                          Apply
                          <Switch
                            checked={l.status !== 'left-out'}
                            aria-label={`Apply ${l.name}`}
                            onCheckedChange={(on) =>
                              useTuning.getState().chooseEmit(l.kind, l.name, on ? null : 'leave-out')
                            }
                          />
                        </span>
                      ) : (
                        <Select
                          items={SELECT_ITEMS}
                          value={l.status === 'forced' ? USE : KEEP}
                          onValueChange={(v) =>
                            useTuning.getState().chooseEmit(l.kind, l.name, v === USE ? 'force' : null)
                          }
                        >
                          <SelectTrigger size="sm" className="ml-auto w-44" aria-label={`Value of ${l.name}`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {SELECT_ITEMS.map((i) => (
                              <SelectItem key={i.value} value={i.value}>
                                {i.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {lines.length > 0 && (
          <DialogFooter>
            <Button variant="outline" disabled={!chosen} onClick={() => useTuning.getState().resetEmitChoices()}>
              Reset choices
            </Button>
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
