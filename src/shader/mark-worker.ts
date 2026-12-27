// Traces the DJ's logo away from the page that draws the live output.
import { traceMark } from "./mark";

onmessage = ({ data: { picture, alpha, margin, card } }) => {
  try {
    const mark = traceMark(picture, alpha, margin, card);
    postMessage(mark, {
      transfer: [
        mark.far.buffer,
        mark.paint.buffer,
        mark.lines.buffer,
      ] as ArrayBuffer[],
    });
  } catch (e) {
    postMessage(e instanceof Error ? e.message : String(e));
  }
};
