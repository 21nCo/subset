import '@21n/fonts/styles.css';
import '@subset.dev/ui/base.css';
import '@subset.dev/ui/schemes.css';
import { mount } from 'svelte';
import App from './App.svelte';

mount(App, { target: document.getElementById('app')! });
