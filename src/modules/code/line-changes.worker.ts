import { compareLines } from './line-changes';

self.onmessage = ({ data }: MessageEvent<{ before: string; text: string }>) => {
  self.postMessage(compareLines(data.before, data.text));
};
