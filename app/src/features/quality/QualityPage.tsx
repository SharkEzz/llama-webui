import { useEffect } from 'react';
import { startBenchSync, useBench } from '@/lib/bench';
import { startQualitySync, useQuality } from '@/lib/quality';
import { QualityForm } from './QualityForm';
import { QualityHistory } from './QualityHistory';
import { QualityLiveCard } from './QualityLiveCard';

/** Quality: a new run and the run in progress at the top, the history of scores below. */
export function QualityPage() {
  useEffect(() => {
    startQualitySync();
    void useQuality.getState().load();
    // A speed benchmark holds llama-server too: its live state turns Start off.
    startBenchSync();
    void useBench.getState().load();
  }, []);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-3xl font-semibold tracking-tight">Quality</h1>
      <div id="new" className="grid scroll-mt-4 items-start gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <QualityForm />
        <QualityLiveCard />
      </div>
      <div id="history" className="scroll-mt-4">
        <QualityHistory />
      </div>
    </div>
  );
}
