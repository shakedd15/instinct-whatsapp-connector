import { createRoot } from 'react-dom/client';

const input = document.querySelector<HTMLTextAreaElement>('#draft-text');
const counter = document.querySelector<HTMLElement>('#draft-counter');

if (input && counter) {
  const root = createRoot(counter);
  const format = new Intl.NumberFormat('he-IL');
  const refreshCounter = () => {
    const length = Array.from(input.value).length;
    root.render(<>{format.format(length)} תווים</>);
  };
  input.addEventListener('input', refreshCounter);
  refreshCounter();
}
