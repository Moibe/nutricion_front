import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// "Usuarios" vivía aquí y ahora es un bloque de /configuracion (que es quien
// revisa el permiso). Se queda solo para favoritos y pestañas viejas.
export const GET: RequestHandler = () => redirect(307, '/configuracion');
