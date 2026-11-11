import './theme.css';
import { mount } from 'svelte';
import App from './App.svelte';

document.documentElement.dataset.theme = 'dark';

const app = mount(App, {
  target: document.getElementById('app'),
});

export default app;
