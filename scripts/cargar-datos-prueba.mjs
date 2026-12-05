// Carga datos de prueba en una instalación local de ArreglaloYA.
//
// Todo se crea a través de la API del backend, con las mismas reglas que usa
// la aplicación: no se inserta nada a mano en la base de datos. Así los datos
// quedan coherentes (historial, bitácora, avisos, constancias y pagos).
//
// Requisitos:
//   1. Migraciones aplicadas (npx prisma migrate deploy).
//   2. El primer administrador creado (npm run admin:create-first).
//   3. El backend encendido (npm run start:dev).
//
// Uso:
//   npm run datos:prueba
//
// El script pide el correo y la contraseña del administrador, y la contraseña
// que tendrán las cuentas de prueba. No guarda ni muestra contraseñas.
// Para usarlo sin preguntas (por ejemplo, en un script propio), defina:
//   DATOS_ADMIN_CORREO, DATOS_ADMIN_CLAVE y DATOS_CLAVE.
// Otras variables opcionales:
//   API_URL       URL base de la API (por defecto http://localhost:3000/api).
//   DATOS_SUFIJO  Texto que se agrega a los correos para cargar los datos otra
//                 vez en la misma base (por ejemplo DATOS_SUFIJO=2 crea
//                 maria.perez2@prueba.test).
import { Buffer } from 'node:buffer';
import readline from 'node:readline';

const API = (process.env.API_URL ?? 'http://localhost:3000/api').replace(
  /\/$/,
  '',
);
const SUFFIX = (process.env.DATOS_SUFIJO ?? '').trim();
const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,72}$/;
const HOUR = 60 * 60 * 1000;
const ALL_DAYS = [
  'LUNES',
  'MARTES',
  'MIERCOLES',
  'JUEVES',
  'VIERNES',
  'SABADO',
  'DOMINGO',
];

// Foto PNG de 1x1 (cada solicitud exige al menos una) y un PDF mínimo como
// documento de respaldo del trabajador.
const PHOTO = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const PDF = Buffer.from(
  '%PDF-1.7\n% Documento de prueba de ArreglaloYA\n%%EOF\n',
);

// ---------------------------------------------------------------- preguntas

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    let muted = false;
    rl._writeToOutput = (text) => {
      if (!muted) rl.output.write(text);
    };
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
    muted = hidden;
  });
}

async function readSettings() {
  const fromEnv = {
    adminEmail: process.env.DATOS_ADMIN_CORREO,
    adminPassword: process.env.DATOS_ADMIN_CLAVE,
    password: process.env.DATOS_CLAVE,
  };
  const missing = Object.entries(fromEnv).filter(([, value]) => !value);
  if (missing.length > 0 && !process.stdin.isTTY) {
    fail(
      'Sin una terminal interactiva, defina DATOS_ADMIN_CORREO, DATOS_ADMIN_CLAVE y DATOS_CLAVE.',
    );
  }
  const adminEmail =
    fromEnv.adminEmail ?? (await ask('Correo del administrador: '));
  const adminPassword =
    fromEnv.adminPassword ??
    (await ask('Contraseña del administrador: ', { hidden: true }));
  let password = fromEnv.password;
  while (!password) {
    const first = await ask(
      'Contraseña para las cuentas de prueba (8 o más caracteres, con letras y números): ',
      {
        hidden: true,
      },
    );
    if (!PASSWORD_RULE.test(first)) {
      console.log('  Debe tener al menos 8 caracteres, con letras y números.');
      continue;
    }
    if ((await ask('Repita la contraseña: ', { hidden: true })) !== first) {
      console.log('  Las contraseñas no coinciden.');
      continue;
    }
    password = first;
  }
  if (!PASSWORD_RULE.test(password))
    fail('DATOS_CLAVE debe tener al menos 8 caracteres, con letras y números.');
  return { adminEmail, adminPassword, password };
}

function fail(message) {
  console.error(`\nNo se cargaron los datos: ${message}`);
  process.exit(1);
}

// ---------------------------------------------------------------- API

class ApiError extends Error {
  constructor(method, path, status, body) {
    const message = Array.isArray(body?.message)
      ? body.message.join('; ')
      : (body?.message ?? '');
    super(
      `${method} ${path} respondió ${status}${message ? `: ${message}` : ''}`,
    );
    this.status = status;
  }
}

async function call(method, path, token, body, form) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  let payload;
  if (form) {
    payload = form;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(API + path, { method, headers, body: payload });
  } catch {
    fail(
      `no se pudo conectar con ${API}. ¿Está encendido el backend (npm run start:dev)?`,
    );
  }
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) throw new ApiError(method, path, response.status, data);
  return data;
}

const login = async (email, password) =>
  (await call('POST', '/auth/login', null, { email, password })).accessToken;

/** Correo sin tildes ni espacios: «María Pérez» -> maria.perez@prueba.test */
function emailOf(firstName, lastName) {
  const plain = (text) =>
    text
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z]/g, '');
  return `${plain(firstName)}.${plain(lastName)}${SUFFIX}@prueba.test`;
}

const sameName = (a, b) =>
  a.localeCompare(b, 'es', { sensitivity: 'base' }) === 0;

// ---------------------------------------------------------------- pasos

async function ensureZones(admin, names) {
  const existing = await call('GET', '/catalogs/admin/zones', admin);
  const zones = {};
  for (const name of names) {
    const found = existing.find((zone) => sameName(zone.name, name));
    if (found && !found.isActive)
      fail(`la zona «${found.name}» existe pero está inactiva.`);
    zones[name] =
      found ?? (await call('POST', '/catalogs/zones', admin, { name }));
    console.log(
      `  Zona ${zones[name].name}: ${found ? 'ya existía' : 'creada'}`,
    );
  }
  return zones;
}

async function findCategories(names) {
  const active = await call('GET', '/catalogs/categories');
  const categories = {};
  for (const name of names) {
    const found = active.find((category) => sameName(category.name, name));
    if (!found)
      fail(
        `no hay una categoría activa «${name}». La crea la migración inicial.`,
      );
    categories[name] = found;
  }
  return categories;
}

async function register(password, firstName, lastName, phone) {
  const email = emailOf(firstName, lastName);
  try {
    const { accessToken } = await call('POST', '/auth/register', null, {
      firstName,
      lastName,
      email,
      password,
      phone,
    });
    return { firstName, lastName, email, phone, token: accessToken };
  } catch (error) {
    if (error.status === 409) {
      fail(
        `${email} ya existe: los datos de prueba ya están cargados. Para cargarlos otra vez use DATOS_SUFIJO=2.`,
      );
    }
    throw error;
  }
}

async function createWorker(
  user,
  { years, description, zone, categories, days, from, to },
) {
  await call('POST', '/worker-profile', user.token, {
    yearsOfExperience: years,
    description,
    zoneId: zone.id,
    categoryIds: categories.map((category) => category.id),
    schedules: days.map((dayOfWeek) => ({
      dayOfWeek,
      startTime: from,
      endTime: to,
    })),
  });
  const form = new FormData();
  form.append('type', 'IDENTIDAD');
  form.append(
    'file',
    new Blob([PDF], { type: 'application/pdf' }),
    'carnet-de-identidad.pdf',
  );
  await call(
    'POST',
    '/worker-profile/me/documents',
    user.token,
    undefined,
    form,
  );
  const submitted = await call('POST', '/worker-profile/me/submit', user.token);
  user.profileId = submitted.id;
  return user;
}

async function approve(admin, worker, password) {
  await call(
    'PATCH',
    `/worker-profile/admin/profiles/${worker.profileId}/status`,
    admin,
    { status: 'APROBADO' },
  );
  // El token se valida contra la base en cada petición; se renueva por claridad.
  worker.token = await login(worker.email, password);
}

let slot = 0;
/** Fechas futuras distintas (cada 5 horas) para que los trabajos no se crucen. */
function nextStart() {
  const date = new Date(Date.now() + (30 + 5 * slot++) * HOUR);
  date.setUTCMinutes(0, 0, 0);
  return date.toISOString();
}

async function publishOrder(
  client,
  category,
  zone,
  description,
  budgetAmount,
  addressLine,
) {
  const form = new FormData();
  form.append('categoryId', category.id);
  form.append('zoneId', zone.id);
  form.append('description', description);
  form.append('budgetAmount', budgetAmount);
  form.append('addressLine', addressLine);
  form.append('images', new Blob([PHOTO], { type: 'image/png' }), 'foto.png');
  return (await call('POST', '/orders', client.token, undefined, form)).order;
}

function sendOffer(worker, orderId, amount, minutes) {
  return call('POST', `/offers/orders/${orderId}`, worker.token, {
    amount,
    requiresVisit: false,
    materialsIncluded: true,
    proposedStartAt: nextStart(),
    estimatedDurationMinutes: minutes,
  });
}

async function agreedJob(client, worker, order, amount, minutes) {
  const offer = await sendOffer(worker, order.id, amount, minutes);
  await call('POST', `/offers/${offer.id}/accept`, client.token);
  return order.id;
}

async function finishedJob(client, worker, order, amount, minutes) {
  const orderId = await agreedJob(client, worker, order, amount, minutes);
  const payments = await call(
    'GET',
    `/orders/${orderId}/payments`,
    worker.token,
  );
  const advance = payments.payments.find(
    (payment) => payment.concept === 'ANTICIPO',
  );
  await call(
    'POST',
    `/orders/${orderId}/payments/ANTICIPO/declarations`,
    worker.token,
    {
      amount: advance.expectedAmount,
      method: 'EFECTIVO',
    },
  );
  await call('POST', `/orders/${orderId}/start`, worker.token);
  await call('POST', `/orders/${orderId}/finish`, worker.token);
  return orderId;
}

async function closedJob(client, worker, order, amount, minutes) {
  const orderId = await finishedJob(client, worker, order, amount, minutes);
  const { balance } = await call(
    'GET',
    `/orders/${orderId}/payments`,
    worker.token,
  );
  for (const user of [client, worker]) {
    await call(
      'POST',
      `/orders/${orderId}/payments/SALDO/declarations`,
      user.token,
      {
        amount: balance.amount,
        method: 'QR',
      },
    );
  }
  await call('POST', `/orders/${orderId}/confirm-conformity`, client.token);
  return orderId;
}

/** Calificar puede no estar habilitado en esta versión del backend: se avisa y se sigue. */
async function rate(author, orderId, rating, comment) {
  try {
    const review = await call(
      'POST',
      `/orders/${orderId}/reviews`,
      author.token,
      { rating, comment },
    );
    return review.pendingReview ? 'marcada para revisión' : 'guardada';
  } catch (error) {
    return `no se guardó (${error.message})`;
  }
}

// ---------------------------------------------------------------- programa

const settings = await readSettings();
console.log(`\nCargando datos de prueba en ${API} ...`);
let admin;
try {
  admin = await login(settings.adminEmail, settings.adminPassword);
} catch (error) {
  fail(`no se pudo iniciar sesión como administrador (${error.message}).`);
}

try {
  console.log('\n1. Catálogos');
  const zones = await ensureZones(admin, ['Cercado', 'Quillacollo', 'Sacaba']);
  const { Plomería: plumbing, Electricidad: electricity } =
    await findCategories(['Plomería', 'Electricidad']);

  console.log('\n2. Cuentas');
  const pw = settings.password;
  const maria = await register(pw, 'María', 'Pérez', '76543210');
  const jorge = await register(pw, 'Jorge', 'Rojas', '71122334');
  const carlos = await register(pw, 'Carlos', 'Mamani', '70011002');
  const ana = await register(pw, 'Ana', 'Quispe', '70011003');
  const luis = await register(pw, 'Luis', 'Choque', '70011004');
  const pedro = await register(pw, 'Pedro', 'Vargas', '70011005');
  const sofia = await register(pw, 'Sofía', 'Torrez', '70011006');
  const rosa = await register(pw, 'Rosa', 'Flores', '70011007');
  console.log('  2 clientes y 6 trabajadores registrados');

  console.log('\n3. Perfiles de trabajador');
  const weekdays = ALL_DAYS.slice(0, 6);
  await createWorker(carlos, {
    years: 12,
    description: 'Plomero con experiencia en instalaciones de agua y gas.',
    zone: zones.Cercado,
    categories: [plumbing],
    days: ALL_DAYS,
    from: '07:00',
    to: '21:00',
  });
  await createWorker(ana, {
    years: 5,
    description: 'Plomería y electricidad domiciliaria.',
    zone: zones.Cercado,
    categories: [plumbing, electricity],
    days: weekdays,
    from: '08:00',
    to: '18:00',
  });
  await createWorker(luis, {
    years: 8,
    description: 'Electricista: tableros, tomacorrientes e iluminación.',
    zone: zones.Quillacollo,
    categories: [electricity],
    days: ALL_DAYS,
    from: '07:00',
    to: '21:00',
  });
  await createWorker(pedro, {
    years: 4,
    description: 'Plomero. Atiende emergencias.',
    zone: zones.Cercado,
    categories: [plumbing],
    days: weekdays,
    from: '09:00',
    to: '17:00',
  });
  await createWorker(sofia, {
    years: 3,
    description: 'Instalaciones eléctricas y revisión de medidores.',
    zone: zones.Sacaba,
    categories: [electricity],
    days: weekdays,
    from: '08:00',
    to: '16:00',
  });
  await createWorker(rosa, {
    years: 2,
    description: 'Plomería básica: grifos, sifones y cisternas.',
    zone: zones.Cercado,
    categories: [plumbing],
    days: weekdays,
    from: '08:00',
    to: '12:00',
  });
  for (const worker of [carlos, ana, luis, pedro, sofia])
    await approve(admin, worker, pw);
  console.log(
    '  Aprobados: Carlos, Ana, Luis, Pedro y Sofía · Rosa queda PENDIENTE de verificación',
  );

  console.log('\n4. Solicitudes de servicio y trabajos');
  const negotiating = await publishOrder(
    maria,
    plumbing,
    zones.Cercado,
    'Fuga de agua debajo del lavaplatos de la cocina; necesito a alguien esta semana.',
    '200',
    'Av. Heroínas 123',
  );
  await sendOffer(ana, negotiating.id, '180', 90);
  const published = await publishOrder(
    maria,
    electricity,
    zones.Cercado,
    'Instalar tres tomacorrientes nuevos en la sala, con su cableado.',
    '350',
    'Av. Heroínas 123',
  );
  const finished = await finishedJob(
    maria,
    carlos,
    await publishOrder(
      maria,
      plumbing,
      zones.Cercado,
      'Cambio de la grifería del baño principal.',
      '250',
      'Av. Heroínas 123',
    ),
    '230',
    60,
  );
  const closed = await closedJob(
    maria,
    carlos,
    await publishOrder(
      maria,
      plumbing,
      zones.Cercado,
      'Reparación del calefón a gas, no enciende el piloto.',
      '300',
      'Av. Heroínas 123',
    ),
    '280',
    120,
  );
  const closedFlagged = await closedJob(
    jorge,
    carlos,
    await publishOrder(
      jorge,
      plumbing,
      zones.Cercado,
      'Destapar la cañería del patio que se rebalsa.',
      '150',
      'Calle Jordán 456',
    ),
    '140',
    60,
  );
  const agreed = await agreedJob(
    jorge,
    luis,
    await publishOrder(
      jorge,
      electricity,
      zones.Quillacollo,
      'Revisión del tablero eléctrico: salta la térmica.',
      '200',
      'Av. Blanco Galindo km 12',
    ),
    '190',
    90,
  );
  console.log(
    '  6 solicitudes: en negociación, publicada, terminada, 2 cerradas y 1 acordada',
  );

  console.log('\n5. Calificaciones');
  console.log(
    `  María califica a Carlos (5): ${await rate(maria, closed, 5, 'Muy puntual y dejó todo limpio.')}`,
  );
  console.log(
    `  Carlos califica a María (5): ${await rate(carlos, closed, 5, 'Clienta clara y amable.')}`,
  );
  console.log(
    `  Jorge califica a Carlos (2): ${await rate(jorge, closedFlagged, 2, 'Llegó tarde y fue un tarado conmigo.')}`,
  );

  console.log('\n6. Cambio de zona');
  await call('POST', '/worker-profile/me/zone-change-requests', pedro.token, {
    toZoneId: zones.Sacaba.id,
    reason: 'Me mudé a Sacaba y quiero atender cerca de mi casa.',
  });
  console.log('  Pedro pidió pasar de Cercado a Sacaba (PENDIENTE)');

  const accounts = [
    [
      'Cliente',
      maria,
      'solicitudes en varios estados; puede calificar el trabajo terminado',
    ],
    ['Cliente', jorge, 'un trabajo acordado con Luis y una opinión marcada'],
    [
      'Trabajador',
      carlos,
      'aprobado (Cercado); trabajos terminados y cerrados',
    ],
    ['Trabajador', ana, 'aprobada (Cercado); oferta en negociación'],
    ['Trabajador', luis, 'aprobado (Quillacollo); trabajo acordado'],
    ['Trabajador', pedro, 'aprobado; cambio de zona a Sacaba pendiente'],
    [
      'Trabajador',
      sofia,
      'aprobada (Sacaba); sin trabajos: puede pedir un cambio de zona',
    ],
    ['Trabajador', rosa, 'perfil pendiente de verificación (con documento)'],
  ];
  console.log(
    '\nListo. Cuentas de prueba (contraseña: la que eligió al empezar):',
  );
  for (const [role, user, note] of accounts) {
    console.log(`  ${role.padEnd(10)} ${user.email.padEnd(32)} ${note}`);
  }
  console.log(`  Admin      ${settings.adminEmail}`);
  console.log('\nSolicitudes:');
  console.log(`  En negociación (Ana ofertó): ${negotiating.id}`);
  console.log(`  Publicada sin ofertas:       ${published.id}`);
  console.log(`  Terminada (Carlos):          ${finished}`);
  console.log(`  Cerrada y calificada:        ${closed}`);
  console.log(`  Cerrada (opinión marcada):   ${closedFlagged}`);
  console.log(`  Acordada (Luis):             ${agreed}`);
} catch (error) {
  fail(error.message);
}
