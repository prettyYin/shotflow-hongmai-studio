FROM maven:3.9-eclipse-temurin-17 AS build
WORKDIR /app
COPY pom.xml .
COPY src ./src
COPY ContainerHealthcheck.java .
RUN javac ContainerHealthcheck.java
RUN mvn -B -DskipTests=false package
FROM eclipse-temurin:17-jre
WORKDIR /app
COPY --from=build /app/target/tool-starter-0.1.0.jar app.jar
COPY --from=build /app/ContainerHealthcheck.class .
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "app.jar"]
