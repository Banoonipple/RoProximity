import { mountSettings } from './settings.js';
import { loadSettings, applyAppearance } from '../utils/ui-client.js';

loadSettings().then(applyAppearance);
mountSettings(document.getElementById('settings-root'));
