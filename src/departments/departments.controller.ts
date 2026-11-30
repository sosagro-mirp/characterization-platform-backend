import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Roles } from '../auth/decorators/roles.decorator';
import { ROLES } from '../auth/constants';
import { Public } from '../auth/decorators/public.decorator';
import { DepartmentsService } from './departments.service';
import { CreateDepartmentDto } from './dto/create-department.dto';
import { UpdateDepartmentDto } from './dto/update-department.dto';

@ApiTags('Departments')
@ApiBearerAuth()
@Roles(ROLES.ADMIN)
@Controller('departments')
export class DepartmentsController {
  constructor(private readonly departmentsService: DepartmentsService) {}

  @Post()
  @ApiOperation({ summary: 'Crear departamento' })
  @ApiResponse({ status: 201, description: 'Departamento creado.' })
  @ApiResponse({ status: 400, description: 'Datos de entrada inválidos.' })
  create(@Body() createDepartmentDto: CreateDepartmentDto) {
    return this.departmentsService.create(createDepartmentDto);
  }

  // Spec 113 — lectura también para RESEARCHER (ámbito de los criterios de
  // selección); crear, editar y borrar siguen siendo solo ADMIN.
  @Roles(ROLES.ADMIN, ROLES.RESEARCHER)
  @Get()
  @ApiOperation({ summary: 'Listar departamentos' })
  @ApiResponse({ status: 200, description: 'Lista de departamentos.' })
  findAll() {
    return this.departmentsService.findAll();
  }

  @Public()
  @Get('public')
  @ApiOperation({
    summary: 'Listar departamentos (público)',
    description:
      'Ruta pública para el selector de filtros del dashboard. No requiere autenticación.',
  })
  @ApiResponse({ status: 200, description: 'Lista de departamentos.' })
  findAllPublic() {
    return this.departmentsService.findAll();
  }

  // Spec 113 — lectura también para RESEARCHER (ámbito de los criterios de
  // selección); crear, editar y borrar siguen siendo solo ADMIN.
  @Roles(ROLES.ADMIN, ROLES.RESEARCHER)
  @Get(':id')
  @ApiOperation({ summary: 'Obtener departamento por ID' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Departamento encontrado.' })
  @ApiResponse({ status: 404, description: 'Departamento no encontrado.' })
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.departmentsService.findOne(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Actualizar departamento' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Departamento actualizado.' })
  @ApiResponse({ status: 404, description: 'Departamento no encontrado.' })
  update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() updateDepartmentDto: UpdateDepartmentDto,
  ) {
    return this.departmentsService.update(id, updateDepartmentDto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Eliminar departamento' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Departamento eliminado.' })
  @ApiResponse({ status: 404, description: 'Departamento no encontrado.' })
  remove(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.departmentsService.remove(id);
  }
}
