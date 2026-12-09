import { createNavigationContainerRef } from '@react-navigation/native';

/** Lets the side panel and the home screen open a screen without being inside one. */
export const navRef = createNavigationContainerRef();
export const goTo = (name: string, params?: Record<string, unknown>) => { if (navRef.isReady()) (navRef.navigate as (n: string, p?: object) => void)(name, params); };
