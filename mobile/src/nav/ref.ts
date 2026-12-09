import { createNavigationContainerRef } from '@react-navigation/native';

/** Lets the home screen and the header open a screen without being inside one. */
export const navRef = createNavigationContainerRef();
export const goTo = (name: string, params?: Record<string, unknown>) => { if (navRef.isReady()) (navRef.navigate as (n: string, p?: object) => void)(name, params); };
