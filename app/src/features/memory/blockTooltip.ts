import { Tooltip } from '@base-ui/react/tooltip';

/** One tooltip for every block of the map: moving to another block moves it there. Its payload is the block's key. */
export const blockTooltip = Tooltip.createHandle<string>();
