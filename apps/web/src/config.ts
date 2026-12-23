// A trailing slash would turn the namespace into "//play", which the server does not have.
const url = (value: string | undefined) => (value || 'http://localhost:3000').replace(/\/+$/, '');

export const config = {
  apiUrl: url(import.meta.env.VITE_API_URL),
  socketUrl: url(import.meta.env.VITE_SOCKET_URL),
};
