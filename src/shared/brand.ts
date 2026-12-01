// Nombre visible de la app. Para cambiarlo, editá solo src/shared/brand.json
// (scripts/launch.mjs también lo lee de ahí para los accesos directos).
// Ojo: la carpeta de datos ("Mi espacio"), las claves guardadas en el
// navegador y el nombre del repositorio NO dependen de esto, así un cambio
// de nombre no rompe nada de lo que ya está guardado.
import brand from "./brand.json";

export const APP_NAME: string = brand.name;
export const APP_DESCRIPTION: string = brand.description;
