// What the user sees on this module's dashboard. See CLAUDE.md.
export default async function dashboard(jarvis) {
  return [
    { type: 'stat', label: 'Status', value: 'Not built', status: 'off' },
    { type: 'text', title: 'Status', text: 'Waiting to be built.' },
  ];
}
