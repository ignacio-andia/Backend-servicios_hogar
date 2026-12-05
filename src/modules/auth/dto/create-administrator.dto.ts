import { RegisterDto } from './register.dto.js';

/**
 * Nueva cuenta de administrador creada por otro administrador (RF-04, CU-04).
 * Pide los mismos datos y aplica las mismas reglas que el registro público
 * (nombre, apellido, correo, contraseña inicial y teléfono opcional). El rol
 * no se envía: siempre es ADMINISTRADOR. El ValidationPipe global
 * (forbidNonWhitelisted) rechaza cualquier otra propiedad.
 */
export class CreateAdministratorDto extends RegisterDto {}
