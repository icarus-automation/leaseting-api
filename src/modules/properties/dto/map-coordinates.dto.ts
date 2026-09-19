import { Validate, ValidatorConstraint, ValidatorConstraintInterface } from 'class-validator';

@ValidatorConstraint({ name: 'isNormalizedPolygon' })
export class IsNormalizedPolygonConstraint implements ValidatorConstraintInterface {
  validate(points: unknown): boolean {
    if (!Array.isArray(points) || points.length < 3) return false;
    return points.every(
      (point) =>
        Array.isArray(point) &&
        point.length === 2 &&
        point.every((coordinate) => typeof coordinate === 'number' && coordinate >= 0 && coordinate <= 1),
    );
  }

  defaultMessage(): string {
    return 'points must contain at least 3 [x, y] pairs with values between 0 and 1';
  }
}

export class MapCoordinatesDTO {
  @Validate(IsNormalizedPolygonConstraint)
  points!: number[][];
}
